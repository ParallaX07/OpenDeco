// The read layer feature services use instead of calling the port directly, so
// HTTP requests never translate 1:1 into router reads. Each registry read is
// fetched at most once per window (limits.fastPollMs for live data, slowPollMs
// for config-type reads); concurrent requests share one in-flight read; the
// answer is the cached value with its read time and a `stale` flag. It still
// reads through the lockout-aware cached port, and never reads while the
// session is unusable (released for the app, the app holds it, login locked...).

import type { RouterPort } from "../deco/port.ts";
import type { SessionState, SessionStatus } from "../deco/session.ts";
import { SessionUnavailableError } from "../deco/session.ts";
import { limits } from "../limits.ts";
import { log } from "../log.ts";

export type ReadResult = { value: unknown; readAt: number; stale: boolean };

// Nothing cached and nothing readable now. Carries the session state for the 503.
export class ReadsUnavailableError extends Error {
  override name = "ReadsUnavailableError";
  readonly state: SessionState;
  readonly retryAt: number | null;
  constructor(state: SessionState, retryAt: number | null, message: string) {
    super(message);
    this.state = state;
    this.retryAt = retryAt;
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
  // `since`: a cached answer read before this time is not enough, ask the Deco again (the
  // session's request gap and the failure backoff still apply). `existingLinkOnly`: never log in
  // for this read; with no live link it answers from the cache (or fails).
  get(name: string, opts?: { since?: number; existingLinkOnly?: boolean }): Promise<ReadResult>;
  // The last cached answer and its age, with no router read at all (null: none yet).
  peek(name: string): ReadResult | null;
  // Drops cached answers (after a write), so the next get() reads the Deco.
  invalidate(...names: string[]): void;
};

export function createReads(deps: {
  port: ReadsPort;
  session: { status(): SessionStatus };
  now?: () => number;
}): Reads {
  const { port, session } = deps;
  const now = deps.now ?? Date.now;
  const entries = new Map<string, { value: unknown; readAt: number }>();
  const inflight = new Map<string, Promise<ReadResult>>();
  const failedAt = new Map<string, number>();
  // Bumped by invalidate(): a read that started before it must not be cached.
  const generation = new Map<string, number>();
  const genOf = (name: string) => generation.get(name) ?? 0;

  const fallback = (name: string, state: SessionState, retryAt: number | null): ReadResult => {
    const e = entries.get(name);
    if (e) return { value: e.value, readAt: e.readAt, stale: true };
    throw new ReadsUnavailableError(state, retryAt, `no data yet: the Deco link is ${state}`);
  };

  async function fetchOne(name: string, existingLinkOnly: boolean): Promise<ReadResult> {
    const started = now();
    const gen = genOf(name);
    try {
      const value = await (existingLinkOnly
        ? port.read(name, { existingLinkOnly })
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
      // A dead link is no reason to hold back a reader that may log in.
      const waited = err instanceof SessionUnavailableError && err.state === "reconnect_wait";
      if (!waited && !(existingLinkOnly && err instanceof SessionUnavailableError)) {
        failedAt.set(name, now());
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
      // Only our own entry: invalidate() may have dropped it for a newer read.
      if (!existingLinkOnly && gen === genOf(name)) inflight.delete(name);
    }
  }

  return {
    invalidate(...names) {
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
    async get(name, { since = 0, existingLinkOnly = false } = {}) {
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
      const pending = inflight.get(name);
      if (pending) return pending;
      const failed = failedAt.get(name);
      if (failed !== undefined && t - failed < limits.readFailureBackoffMs) {
        return fallback(name, st.state, st.retryAt);
      }
      const p = fetchOne(name, existingLinkOnly);
      // Not shared: a reader that may log in must not fail with one that may not.
      if (!existingLinkOnly) inflight.set(name, p);
      return p;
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

// Oldest read time and whether any read was stale, over a set of results.
export function readMeta(results: readonly (ReadResult | null)[]): {
  readAt: number;
  stale: boolean;
} {
  const got = results.filter((r): r is ReadResult => r !== null);
  return {
    readAt: Math.min(...got.map((r) => r.readAt)),
    stale: got.some((r) => r.stale),
  };
}

// Optional reads: a failure becomes null instead of failing the view.
export async function tryGet(
  reads: Reads,
  name: string,
  opts?: { since?: number; existingLinkOnly?: boolean },
): Promise<ReadResult | null> {
  try {
    return await reads.get(name, opts);
  } catch (err) {
    if (err instanceof ReadsUnavailableError) return null;
    throw err;
  }
}
