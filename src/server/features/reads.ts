// The read layer feature services use instead of calling the port directly, so
// HTTP requests never translate 1:1 into router reads. Each registry read is
// fetched at most once per window (limits.fastPollMs for live data, slowPollMs
// for config-type reads); concurrent requests share one in-flight read; the
// answer is the cached value with its read time and a `stale` flag. It still
// reads through the lockout-aware cached port, and never reads while the
// session is unusable (released for the app, the app holds it, login locked...).
//
// Stale-while-revalidate, only for a call that asks for it (`allowStale`, the screen GETs):
// an expired answer goes out at once, marked stale, and one refresh is started behind it.
// Only such a call starts it, so the Deco sees the same reads as if it had waited. Never
// while a write is unsettled, and never for anything read before the last one.
//
// A screen's reads are queued with a ticket: the session serves the newest request's first,
// background refreshes last, and drops the ones whose every requester has gone away. It never
// changes which reads are asked for, and nothing else (writes, the gate) gets a ticket.

import { AsyncLocalStorage } from "node:async_hooks";
import type { Db } from "../db/client.ts";
import type { RouterPort } from "../deco/port.ts";
import type { ReadTicket, SessionState, SessionStatus } from "../deco/session.ts";
import { ReadDroppedError, SessionUnavailableError } from "../deco/session.ts";
import { limits } from "../limits.ts";
import { log } from "../log.ts";
import { writeJobsRepo } from "../repos/writeJobsRepo.ts";

// The HTTP request a read is made for: a later one outranks an earlier one.
type Request = { rank: number; signal: AbortSignal; gone?: (() => void)[] };
const requests = new AsyncLocalStorage<Request>();
let lastRank = 0;

export const inRequest = <T>(signal: AbortSignal, run: () => T): T =>
  requests.run({ rank: ++lastRank, signal }, run);

// For work a handler starts that outlives it (a gate job): async work inherits the request, and
// its reads must be neither reordered nor dropped with it.
export const outsideRequest = <T>(run: () => T): T => requests.exit(run);

function whenGone(request: Request, leave: () => void): void {
  if (!request.gone) {
    const gone: (() => void)[] = (request.gone = []);
    // One listener a request, however many reads it waits for.
    request.signal.addEventListener("abort", () => gone.forEach((f) => f()), { once: true });
  }
  request.gone.push(leave);
}

// A read on its way. `waiters` counts the requests still waiting for it; Infinity once someone
// waits who cannot leave (no screen request, or a background refresh), so it is never dropped.
type Flight = { p: Promise<ReadResult>; ticket?: ReadTicket; waiters: number };

export type ReadMeta = {
  readAt: number;
  stale: boolean;
  // Set only when a refresh of the stale value is under way: asking again shortly is worthwhile.
  refreshing?: boolean;
};
export type ReadResult = ReadMeta & { value: unknown };

export type ReadOpts = {
  // A cached answer read before this time is not enough, ask the Deco again (the session's
  // request gap and the failure backoff still apply).
  since?: number;
  // Never log in for this read; with no live link it answers from the cache (or fails).
  existingLinkOnly?: boolean;
  // An expired answer will do while it is read again. Screen views only.
  allowStale?: boolean;
};

// True when a value read at `readAt` must not be served stale: a write job is running or
// waiting for Keep Changes, one was submitted or moved since that read (another process's
// too), or `busy` (the post-write lockout, a watch).
export const unsettledWrites =
  (db: Db, busy: () => boolean = () => false) =>
  (readAt: number): boolean =>
    busy() || writeJobsRepo.anyActive(db) || writeJobsRepo.changedSince(db, readAt);

// Nothing cached and nothing readable now. Carries the session state for the 503.
export class ReadsUnavailableError extends Error {
  override name = "ReadsUnavailableError";
  readonly state: SessionState;
  readonly retryAt: number | null;
  // The last attempt found that this firmware doesn't have the read at all.
  readonly absent: boolean;
  constructor(state: SessionState, retryAt: number | null, message: string, absent = false) {
    super(message);
    this.state = state;
    this.retryAt = retryAt;
    this.absent = absent;
  }
}

// Live data, polled on the fast window. Every other read is config-type.
export const FAST_READS: ReadonlySet<string> = new Set([
  "CLIENT_LIST_GET",
  "CLIENT_LIST_SPEED_GET",
  "DEVICE_LIST_GET",
  "DEVICE_LIST_SPEED_GET",
  "INTERNET_GET",
]);

// "disconnected" is the idle-released session: the next read logs in again.
const READABLE: ReadonlySet<SessionState> = new Set(["connected", "disconnected"]);

export type ReadsPort = RouterPort & {
  isStale?(name: string): boolean;
  cachedAt?(name: string): number | undefined;
};

export type Reads = {
  get(name: string, opts?: ReadOpts): Promise<ReadResult>;
  // The last cached answer and its age, with no router read at all (null: none yet).
  peek(name: string): ReadResult | null;
  // Drops cached answers (after a write), so the next get() reads the Deco.
  invalidate(...names: string[]): void;
};

// Every cached answer with its read time, for the backup export. Never reads.
export type ReadsCache = {
  cached(): { name: string; value: unknown; readAt: number }[];
};

export function createReads(deps: {
  port: ReadsPort;
  session: { status(): SessionStatus };
  now?: () => number;
  // unsettledWrites(). Without it nothing is ever served stale.
  unsettled?: (readAt: number) => boolean;
}): Reads & ReadsCache {
  const { port, session } = deps;
  const now = deps.now ?? Date.now;
  const entries = new Map<string, { value: unknown; readAt: number }>();
  const inflight = new Map<string, Flight>();
  const failedAt = new Map<string, number>();
  // Kept beside failedAt: a read in its back-off still says why it has nothing.
  const absent = new Set<string>();
  // Bumped by invalidate(): a read that started before it must not be cached.
  const generation = new Map<string, number>();
  const genOf = (name: string) => generation.get(name) ?? 0;
  // Any invalidate means something was (about to be) changed: nothing read before it is
  // served stale, whether or not its own name was listed.
  let invalidatedAt = -Infinity;

  const fallback = (name: string, state: SessionState, retryAt: number | null): ReadResult => {
    const e = entries.get(name);
    if (e) return { value: e.value, readAt: e.readAt, stale: true };
    const message = `no data yet: the Deco link is ${state}`;
    throw new ReadsUnavailableError(state, retryAt, message, absent.has(name));
  };

  // `request` waits for this read (none: a caller that stays).
  function wait(name: string, flight: Flight, request: Request | undefined): void {
    const { ticket } = flight;
    if (!ticket) return;
    ticket.rank = Math.max(ticket.rank, request?.rank ?? Infinity);
    if (!request) {
      flight.waiters = Infinity;
      return;
    }
    flight.waiters++;
    whenGone(request, () => {
      // Not one already sent: it finishes and fills the cache.
      if (--flight.waiters > 0 || !ticket.drop?.()) return;
      if (inflight.get(name) === flight) inflight.delete(name);
    });
  }

  async function fetchOne(
    name: string,
    existingLinkOnly: boolean,
    flight: Flight,
  ): Promise<ReadResult> {
    const started = now();
    const gen = genOf(name);
    try {
      const { ticket } = flight;
      const value = await (existingLinkOnly
        ? port.read(name, { existingLinkOnly })
        : ticket
          ? port.read(name, { ticket })
          : port.read(name));
      const took = now() - started;
      // Includes the wait in the session queue and any login it had to do first.
      if (took >= limits.slowReadLogMs) log.info(`slow read ${name} ${took} ms`);
      // Served from the cached port's last read (write lockout): no router traffic.
      if (port.isStale?.(name)) {
        const readAt = port.cachedAt?.(name) ?? entries.get(name)?.readAt ?? now();
        return { value, readAt, stale: true };
      }
      const readAt = now();
      // Invalidated while this read was out: it may predate a write. Hand it to
      // its waiters but never cache it.
      if (gen !== genOf(name)) return { value, readAt, stale: true };
      entries.set(name, { value, readAt });
      failedAt.delete(name);
      return { value, readAt, stale: false };
    } catch (err) {
      // Never sent, and not a failure of the Deco's.
      if (err instanceof ReadDroppedError) {
        const st = session.status();
        return fallback(name, st.state, st.retryAt);
      }
      // A dead link is no reason to hold back a reader that may log in.
      const waited = err instanceof SessionUnavailableError && err.state === "reconnect_wait";
      if (!waited && !(existingLinkOnly && err instanceof SessionUnavailableError)) {
        failedAt.set(name, now());
        // By name: only the session may import the transport's error classes.
        if (err instanceof Error && err.name === "NotImplementedError") absent.add(name);
        else absent.delete(name);
      }
      const st = session.status();
      const state = err instanceof SessionUnavailableError ? err.state : st.state;
      log.warn(`read ${name} failed`, err instanceof Error ? err.name : "error");
      return fallback(
        name,
        state,
        err instanceof SessionUnavailableError ? err.retryAt : st.retryAt,
      );
    } finally {
      // Only our own entry: invalidate() or a drop may have made way for a newer read.
      if (inflight.get(name) === flight) inflight.delete(name);
    }
  }

  return {
    invalidate(...names) {
      invalidatedAt = now();
      for (const n of names) {
        entries.delete(n);
        failedAt.delete(n);
        inflight.delete(n);
        generation.set(n, genOf(n) + 1);
      }
    },
    peek(name) {
      const e = entries.get(name);
      if (!e) return null;
      const ttl = FAST_READS.has(name) ? limits.fastPollMs : limits.slowPollMs;
      return { value: e.value, readAt: e.readAt, stale: now() - e.readAt >= ttl };
    },
    cached: () => [...entries].map(([name, e]) => ({ name, ...e })),
    async get(name, { since = 0, existingLinkOnly = false, allowStale = false } = {}) {
      const t = now();
      const e = entries.get(name);
      const ttl = FAST_READS.has(name) ? limits.fastPollMs : limits.slowPollMs;
      // An unusable session serves the cache as stale, never as fresh.
      const st = session.status();
      // "reconnect_wait" is also the state while a login is under way. With nothing cached, queue
      // behind that login: the session itself refuses (no second attempt) when it is a real wait.
      const queue = st.state === "reconnect_wait" && !e;
      if (!READABLE.has(st.state) && !queue) return fallback(name, st.state, st.retryAt);
      if (e && t - e.readAt < ttl && e.readAt >= since)
        return { value: e.value, readAt: e.readAt, stale: false };
      const usable =
        allowStale &&
        !existingLinkOnly &&
        e !== undefined &&
        e.readAt >= since &&
        e.readAt > invalidatedAt &&
        t - e.readAt < limits.staleServeMaxMs &&
        deps.unsettled?.(e.readAt) === false
          ? { value: e.value, readAt: e.readAt, stale: true }
          : null;
      // Only a screen's reads are ranked and may be dropped.
      const screen = allowStale && !existingLinkOnly;
      const request = screen ? requests.getStore() : undefined;
      // The screen has gone: nothing more is queued for it.
      if (request?.signal.aborted) return usable ?? fallback(name, st.state, st.retryAt);
      const pending = inflight.get(name);
      if (pending) {
        if (usable) return { ...usable, refreshing: true };
        wait(name, pending, request);
        return pending.p;
      }
      const failed = failedAt.get(name);
      // A caller with an answer in hand waits longer, so the client's follow-up GET after a
      // failed refresh is not a second attempt before the next poll.
      const backoff = usable ? limits.staleRetryAfterFailureMs : limits.readFailureBackoffMs;
      if (failed !== undefined && t - failed < backoff) {
        return fallback(name, st.state, st.retryAt);
      }
      // A refresh behind a stale answer is background work: it goes last and stays queued.
      const ticket = screen && (usable || request) ? { rank: 0 } : undefined;
      const flight = { ticket, waiters: usable ? Infinity : 0 } as Flight;
      // Not shared: a reader that may log in must not fail with one that may not.
      if (!existingLinkOnly) inflight.set(name, flight);
      const p = (flight.p = fetchOne(name, existingLinkOnly, flight));
      if (!usable) {
        wait(name, flight, request);
        return p;
      }
      // It rejects only if the entry was dropped meanwhile, and then nobody is waiting.
      p.catch(() => {});
      return { ...usable, refreshing: true };
    },
  };
}

// The 503 body: session state and retry time, no secrets.
export function unavailableBody(err: ReadsUnavailableError) {
  return {
    error: "the Deco is not reachable right now",
    session: { state: err.state, retryAt: err.retryAt },
  };
}

// Oldest read time and whether any read was stale, over a set of results (or metas).
// `refreshing` only when every stale one is being read again: one that failed must not be
// tried again by the follow-up.
export function readMeta(results: readonly (ReadMeta | null)[]): ReadMeta {
  const got = results.filter((r): r is ReadMeta => r !== null);
  const old = got.filter((r) => r.stale);
  return {
    readAt: Math.min(...got.map((r) => r.readAt)),
    stale: old.length > 0,
    ...(old.length > 0 && old.every((r) => r.refreshing) ? { refreshing: true } : {}),
  };
}

// The reads a screen's view loader takes: each may be answered stale. Never for a write path.
export const forScreen = (reads: Reads): Reads => ({
  ...reads,
  get: (name, opts) => reads.get(name, { ...opts, allowStale: true }),
});

// Optional reads: a failure becomes null instead of failing the view.
export async function tryGet(
  reads: Reads,
  name: string,
  opts?: ReadOpts,
): Promise<ReadResult | null> {
  try {
    return await reads.get(name, opts);
  } catch (err) {
    if (err instanceof ReadsUnavailableError) return null;
    throw err;
  }
}
