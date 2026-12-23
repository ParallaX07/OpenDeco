// The one Deco session. At most one live connection, requests serialized,
// opened on demand (TDP first), released after a quiet spell so the phone app
// keeps working, and never retried after a rejected login.
//
// The "app holds the session" back-off, "Release for the app" and the idea of a
// latched stop after a bad login are adapted from t0mer/Atlantis
// internal/session/session.go and internal/deco/tmp/session.go (Apache License
// 2.0, https://github.com/t0mer/Atlantis). Modified: ported from Go to
// TypeScript, the stop is persisted in SQLite (login_lock). See NOTICE and
// docs/reuse.md.

import type { Db } from "../db/client.ts";
import type { Env } from "../env.ts";
import { limits } from "../limits.ts";
import { log } from "../log.ts";
import { loginLockRepo } from "../repos/loginLockRepo.ts";
import { settingsRepo } from "../repos/settingsRepo.ts";
import { deviceListResultSchema } from "../../shared/schemas/deviceList.ts";
import { ENABLED_GUARDED, isGuardedOpcode } from "./denylist.ts";
import { discover as discoverTdp, sshUsername, type TdpInfo } from "./tdp.ts";
import { EXPECTED_FIRMWARE, REGISTRY, getEntry } from "./registry.ts";
import { isGateTicket, type GateTicket } from "./ticket.ts";
import {
  AuthRejectedError,
  HostKeyMismatchError,
  SshConnectError,
  Transport,
  holdsSession,
  probePort,
  type ConnectOptions,
  type TmpReply,
} from "./transport.ts";

// app_settings key holding the pinned host key ("SHA256:...").
export const HOST_KEY_SETTING = "deco.hostKey";

export type SessionConfig = { host?: string; email?: string; password?: string };

export function sessionConfigFromEnv(
  env: Pick<Env, "DECO_HOST" | "DECO_EMAIL" | "DECO_PASSWORD">,
): SessionConfig {
  return { host: env.DECO_HOST, email: env.DECO_EMAIL, password: env.DECO_PASSWORD };
}

// What a Transport offers the session (a stub in tests).
export type DecoLink = Pick<Transport, "request" | "close" | "hostKey" | "failure">;

export type SessionDeps = {
  db: Db;
  config: SessionConfig;
  discover?: (host: string) => Promise<TdpInfo | null>;
  connect?: (opts: ConnectOptions) => Promise<DecoLink>;
  // app_settings key for the pinned host key. The fake Deco's keys change every
  // start, so fake mode pins under its own key and never touches the real pin.
  hostKeySetting?: string;
  // One login for the life of this session: once a link has existed, any later
  // need to log in throws SingleLoginEndedError instead. For live scripts.
  singleLogin?: boolean;
  // Lets reads graded `inferred` through. Only scripts/live/sweep.ts sets it.
  inferredReads?: boolean;
  // TCP reachability check for probeReachable (a stub in tests).
  probe?: (host: string, port: number, timeoutMs: number) => Promise<boolean>;
  // Tests only: the guarded opcodes treated as enabled, instead of ENABLED_GUARDED.
  enabledGuarded?: ReadonlySet<number>;
};

export type SessionState =
  | "not_configured"
  | "disconnected"
  | "connected"
  | "login_locked"
  | "host_key_changed"
  | "released_for_app"
  | "app_holds_session"
  | "reconnect_wait"
  | "unreachable"
  | "tls_only";

export type SessionStatus = {
  state: SessionState;
  // True after a firmware change (or an unreadable version): writes refused.
  readOnly: boolean;
  readOnlyReason: string | null;
  firmware: string | null;
  // Epoch ms when the panel may try again (release pause or back-off), or null.
  retryAt: number | null;
  // Why logins are locked, when they are.
  lockReason: string | null;
  // The pinned SSH host key, and the new key waiting to be accepted (if any).
  pinnedFingerprint: string | null;
  seenFingerprint: string | null;
};

// The session cannot be used right now, and no login was attempted.
export class SessionUnavailableError extends Error {
  override name = "SessionUnavailableError";
  readonly state: SessionState;
  readonly retryAt: number | null;
  constructor(state: SessionState, message: string, retryAt: number | null = null) {
    super(message);
    this.state = state;
    this.retryAt = retryAt;
  }
}

export type SessionRefusal =
  | "not_in_registry"
  | "wrong_kind"
  | "no_gate_ticket"
  | "wrong_area"
  | "guarded"
  | "read_only"
  | "unverified";

// The session refused to send the opcode. Nothing reached the router.
export class SessionRefusedError extends Error {
  override name = "SessionRefusedError";
  readonly reason: SessionRefusal;
  constructor(reason: SessionRefusal, message: string) {
    super(message);
    this.reason = reason;
  }
}

// A single-login session lost its link and refuses to log in again.
export class SingleLoginEndedError extends SessionUnavailableError {
  override name = "SingleLoginEndedError";
  constructor() {
    super("disconnected", "the Deco link ended and this run does not log in a second time");
  }
}

// A failure that happened before anything reached the Deco: the session refused,
// could not log in, or the connection failed before credentials were sent.
export const failedBeforeSending = (err: unknown): boolean =>
  err instanceof SessionRefusedError ||
  err instanceof SessionUnavailableError ||
  (err instanceof SshConnectError && !err.credentialsSent);

// `existingLinkOnly`: use the live link or throw SessionUnavailableError; never
// connect or log in for this request (the gate's read-back and same-link restore).
export type LinkOptions = { existingLinkOnly?: boolean };

// Marks a screen's read as one the queue may serve out of order (higher `rank` first, 0 for a
// background refresh). The reads layer keeps `rank` current. While the read waits, the session
// sets `drop`: it takes the read out unsent and says so (false once it has started).
export type ReadTicket = { rank: number; drop?: () => boolean };

// The read was taken out of the queue: nobody waits for it. Nothing reached the router.
export class ReadDroppedError extends Error {
  override name = "ReadDroppedError";
}

type Task = { run: () => Promise<void>; queuedAt: number; ticket?: ReadTicket };

// The session's requests waiting their turn, oldest first. One runs at a time.
export class RequestQueue {
  readonly #waiting: Task[] = [];
  #running = false;

  serial<T>(task: () => Promise<T>, ticket?: ReadTicket): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const entry: Task = {
        // A task that throws before returning a promise must not stop the queue.
        run: () => new Promise<T>((r) => r(task())).then(resolve, reject),
        queuedAt: Date.now(),
        ticket,
      };
      this.#waiting.push(entry);
      if (ticket) {
        ticket.drop = () => {
          const at = this.#waiting.indexOf(entry);
          if (at < 0) return false;
          this.#waiting.splice(at, 1);
          reject(new ReadDroppedError("nobody is waiting for this read any more"));
          return true;
        };
      }
      this.#pump();
    });
  }

  #pump(): void {
    if (this.#running || this.#waiting.length === 0) return;
    this.#running = true;
    // A turn later, so that reads asked for together are ranked together.
    queueMicrotask(() => {
      const [next] = this.#waiting.splice(this.#nextIndex(), 1);
      void (next?.run() ?? Promise.resolve()).finally(() => {
        this.#running = false;
        this.#pump();
      });
    });
  }

  // First in, first out, except within the run of screen reads at the head of the queue, where
  // the highest rank goes first. Everything else (writes, the gate's reads, release, close) has
  // no ticket: it keeps its place, and no screen read passes it in either direction.
  #nextIndex(): number {
    const head = this.#waiting[0];
    if (!head?.ticket || Date.now() - head.queuedAt >= limits.screenReadMaxWaitMs) return 0;
    let best = 0;
    let rank = head.ticket.rank;
    for (let i = 1; i < this.#waiting.length; i++) {
      const ticket = this.#waiting[i]!.ticket;
      if (!ticket) break;
      if (ticket.rank > rank) [best, rank] = [i, ticket.rank];
    }
    return best;
  }
}

// `variant`: which of the registry's fixed `params` to send, for reads that have them.
// `allowUnverified`: only for a `userAction` entry below m4-read, and only scripts/live/ passes it.
export type ReadOptions = LinkOptions & {
  variant?: number;
  allowUnverified?: boolean;
  ticket?: ReadTicket;
};

const UNVERIFIED = "the firmware has not been verified on this connection";

const isHostOverride = (v: unknown): v is { from: string; to: string } =>
  typeof v === "object" &&
  v !== null &&
  typeof (v as { from?: unknown }).from === "string" &&
  typeof (v as { to?: unknown }).to === "string";

export class DecoSession {
  readonly #db: Db;
  readonly #config: SessionConfig;
  readonly #discover: (host: string) => Promise<TdpInfo | null>;
  readonly #enabledGuarded: ReadonlySet<number>;
  readonly #connect: (opts: ConnectOptions) => Promise<DecoLink>;
  readonly #hostKeySetting: string;
  readonly #singleLogin: boolean;
  readonly #inferredReads: boolean;
  readonly #probe: NonNullable<SessionDeps["probe"]>;
  #hadLink = false;
  // The address the Deco answers at now. LAN_IP_SET moves it (retarget); the persisted override
  // keeps the move across a restart, while DECO_HOST (config.host) stays as the way back.
  #host: string | undefined;
  #altHost: string | null = null;

  #link: DecoLink | undefined;
  readonly #queue = new RequestQueue();
  #idleTimer: ReturnType<typeof setTimeout> | undefined;
  #pausedUntil = 0;
  #blockedUntil = 0;
  #backoffMs = 0;
  #pendingHostKey: string | null = null;
  #problem: "unreachable" | "tls_only" | null = null;
  // Read-only until the firmware is verified on the current link (fails closed).
  #readOnlyReason: string | null = UNVERIFIED;
  #lastAttemptAt = 0;
  #firmware: string | null = null;
  #closed = false;

  constructor(deps: SessionDeps) {
    this.#db = deps.db;
    this.#config = deps.config;
    this.#enabledGuarded = deps.enabledGuarded ?? ENABLED_GUARDED;
    this.#discover = deps.discover ?? ((host) => discoverTdp(host));
    this.#connect = deps.connect ?? ((opts) => Transport.connect(opts));
    this.#hostKeySetting = deps.hostKeySetting ?? HOST_KEY_SETTING;
    this.#singleLogin = deps.singleLogin ?? false;
    this.#inferredReads = deps.inferredReads ?? false;
    this.#probe = deps.probe ?? probePort;
    this.#host = deps.config.host;
    const moved = settingsRepo.get(deps.db, this.#overrideKey);
    if (isHostOverride(moved) && moved.from === deps.config.host) {
      this.#host = moved.to;
      this.#altHost = moved.from;
    }
  }

  get #overrideKey(): string {
    return `${this.#hostKeySetting}.hostOverride`;
  }

  status(): SessionStatus {
    const lock = loginLockRepo.get(this.#db);
    const now = Date.now();
    let state: SessionState;
    let retryAt: number | null = null;
    if (!this.#configured()) state = "not_configured";
    else if (lock.locked) state = "login_locked";
    else if (this.#pendingHostKey) state = "host_key_changed";
    else if (this.#pausedUntil > now) [state, retryAt] = ["released_for_app", this.#pausedUntil];
    else if (this.#blockedUntil > now) [state, retryAt] = ["app_holds_session", this.#blockedUntil];
    else if (this.#link && !this.#link.failure) state = "connected";
    else if (this.#lastAttemptAt + limits.lockedPortProbeGapMs > now && !this.#problem) {
      [state, retryAt] = ["reconnect_wait", this.#lastAttemptAt + limits.lockedPortProbeGapMs];
    } else state = this.#problem ?? "disconnected";
    return {
      state,
      readOnly: this.#readOnlyReason !== null,
      readOnlyReason: this.#readOnlyReason,
      firmware: this.#firmware,
      retryAt,
      lockReason: lock.locked ? lock.reason : null,
      pinnedFingerprint: this.#pinned(),
      seenFingerprint: this.#pendingHostKey,
    };
  }

  // A read of a registry opcode: an empty body (`{"config_version"}`), or one of the
  // registry's fixed `params` in the app's envelope. Opens the session on demand,
  // serialized with every other request, one login attempt.
  async read(opcode: number, opts: ReadOptions = {}): Promise<TmpReply> {
    const entry = REGISTRY.find((e) => e.opcode === opcode);
    if (!entry) throw new SessionRefusedError("not_in_registry", "opcode is not in the registry");
    if (entry.kind !== "read")
      throw new SessionRefusedError("wrong_kind", `${entry.name} is not a read`);
    const proven = entry.grade === "m4-read" || entry.grade === "m4-verified";
    if (
      entry.userAction
        ? !proven && !opts.allowUnverified
        : entry.grade === "inferred" && !this.#inferredReads
    )
      throw new SessionRefusedError("unverified", `${entry.name} has not been read on our Deco`);
    const variant = opts.variant ?? 0;
    const params = entry.params?.[variant];
    if (entry.params ? !params : variant !== 0)
      throw new SessionRefusedError("not_in_registry", `${entry.name} has no body ${variant}`);
    const body = params && { config_version: Date.now(), params };
    // An action is held to the write rule: none while the firmware is unverified.
    return this.#send(opcode, body, entry.userAction === true, opts, {
      timeoutMs: entry.userAction && limits.optimizationScanTimeoutMs,
      ticket: opts.ticket,
    });
  }

  // A write of a registry opcode, with the write gate's ticket. Refused while
  // the firmware is unverified or changed, checked after the link is up and
  // before anything is sent. The port checks grade and body shape on top.
  async write(
    opcode: number,
    body: Record<string, unknown>,
    ticket: GateTicket,
    opts: LinkOptions = {},
  ): Promise<TmpReply> {
    if (!isGateTicket(ticket)) {
      throw new SessionRefusedError("no_gate_ticket", "writes go through the write gate only");
    }
    const entry = REGISTRY.find((e) => e.opcode === opcode);
    if (!entry) throw new SessionRefusedError("not_in_registry", "opcode is not in the registry");
    if (entry.kind !== "write")
      throw new SessionRefusedError("wrong_kind", `${entry.name} is not a write`);
    if (ticket.area !== entry.area) {
      throw new SessionRefusedError("wrong_area", "the ticket is for another write area");
    }
    if ((entry.guarded || isGuardedOpcode(opcode)) && !this.#enabledGuarded.has(opcode)) {
      throw new SessionRefusedError(
        "guarded",
        `${entry.name} is in the guarded tier and not enabled`,
      );
    }
    return this.#send(opcode, entry.noBody ? undefined : body, true, opts, {
      // Optimize may answer as slowly as the scan.
      timeoutMs: entry.effect === "optimize" && limits.optimizationScanTimeoutMs,
    });
  }

  #send(
    opcode: number,
    body: Record<string, unknown> | undefined,
    isWrite: boolean,
    opts: LinkOptions,
    { timeoutMs, ticket }: { timeoutMs?: number | false; ticket?: ReadTicket } = {},
  ): Promise<TmpReply> {
    return this.#serial(async () => {
      if (opts.existingLinkOnly && (!this.#link || this.#link.failure)) {
        throw new SessionUnavailableError("disconnected", "there is no live Deco link to reuse");
      }
      const link = await this.#ensureLink();
      try {
        if (isWrite && this.#readOnlyReason) {
          throw new SessionRefusedError(
            "read_only",
            `the session is read-only: ${this.#readOnlyReason}`,
          );
        }
        const reply = await (timeoutMs
          ? link.request(opcode, body, timeoutMs)
          : link.request(opcode, body));
        this.#backoffMs = 0;
        return reply;
      } catch (err) {
        this.#afterFailure(link);
        throw err;
      } finally {
        this.#armIdleTimer();
      }
    }, ticket);
  }

  // Is the control port accepting TCP connections? A TDP datagram finds the
  // port (the SSH port can stay shut until one arrives), then a bare connect:
  // no SSH, no login, no session slot. For the gate's post-write waits; callers
  // space the calls at least `lockedPortProbeGapMs` apart.
  async probeReachable(): Promise<boolean> {
    if (!this.#host || this.#closed) return false;
    const found = await this.#find(this.#host);
    if (!found?.tdp.sshAccess) return false;
    return this.#probe(found.host, found.tdp.port, limits.probeConnectTimeoutMs);
  }

  // The gate calls this once a LAN_IP_SET (or its undo) was sent: the Deco answers at `to` from
  // now on. A no-op unless the session is aimed at `from`. The link is dropped (the Deco
  // re-addresses its LAN anyway); the next login finds the Deco by TDP at `to`, and if that
  // finds nothing the old address is tried (a write the Deco never applied). The pinned SSH
  // host key is still the identity check at either address.
  retarget(from: string, to: string): Promise<void> {
    return this.#serial(async () => {
      if (this.#host !== from) {
        // DECO_HOST is not the LAN address the Deco reported: the new address cannot be inferred.
        log.warn("the Deco's LAN address changed, but the session is not aimed at the old one");
        return;
      }
      if (from === to) return;
      this.#altHost = from;
      this.#moveTo(to);
      this.#dropLink();
      // (the 5 s gap since the write stays: the Deco's port shuts after a write)
      log.info("the Deco's LAN address changed: now looking for it at the new address");
    });
  }

  // The address the session is aimed at now (the gate checks it before a LAN IP change).
  currentHost(): string | undefined {
    return this.#host;
  }

  #moveTo(host: string): void {
    this.#host = host;
    if (host === this.#config.host) {
      settingsRepo.remove(this.#db, this.#overrideKey);
    } else {
      const from = this.#config.host;
      settingsRepo.set(this.#db, this.#overrideKey, { from, to: host }, Date.now());
    }
  }

  // TDP discovery at `host`, else at the other address the Deco may be at.
  async #find(host: string): Promise<{ host: string; tdp: TdpInfo } | null> {
    const tdp = await this.#discover(host);
    if (tdp) return { host, tdp };
    const alt = this.#altHost;
    if (!alt || alt === host) return null;
    const other = await this.#discover(alt);
    if (!other) return null;
    this.#altHost = host;
    this.#moveTo(alt);
    return { host: alt, tdp: other };
  }

  // "Release for the app": drop the Deco session now and stay away for
  // `releaseForAppPauseMs`, so the Deco app can log in.
  releaseForApp(): Promise<void> {
    return this.#serial(async () => {
      this.#dropLink();
      this.#pausedUntil = Date.now() + limits.releaseForAppPauseMs;
      log.info("released the Deco session for the app");
    });
  }

  // Ends the panel's own release pause early. It leaves the app back-off and
  // its growth alone (only a successful request resets that), and does not
  // clear the login lock or an unaccepted host key.
  resume(): void {
    this.#pausedUntil = 0;
  }

  // The user accepted the Deco's new SSH host key. They must pass the exact
  // fingerprint they were shown (`status().seenFingerprint`).
  acceptHostKey(fingerprint: string): void {
    if (!this.#pendingHostKey) throw new Error("there is no changed host key to accept");
    if (fingerprint !== this.#pendingHostKey) {
      throw new Error("that is not the host key waiting to be accepted");
    }
    settingsRepo.set(this.#db, this.#hostKeySetting, this.#pendingHostKey, Date.now());
    this.#pendingHostKey = null;
    log.info("accepted the Deco's new SSH host key");
  }

  // Shuts the session down (server stop). Waits for a request in flight.
  close(): Promise<void> {
    this.#closed = true;
    return this.#serial(async () => this.#dropLink());
  }

  // --- internals ---

  #configured(): boolean {
    const { email, password } = this.#config;
    return Boolean(this.#host && email && password);
  }

  #serial<T>(task: () => Promise<T>, ticket?: ReadTicket): Promise<T> {
    return this.#queue.serial(task, ticket);
  }

  #pinned(): string | null {
    const pinned = settingsRepo.get(this.#db, this.#hostKeySetting);
    return typeof pinned === "string" ? pinned : null;
  }

  #dropLink(): void {
    // The next link starts unverified: read-only until its firmware is checked.
    this.#readOnlyReason = UNVERIFIED;
    clearTimeout(this.#idleTimer);
    this.#idleTimer = undefined;
    const link = this.#link;
    this.#link = undefined;
    link?.close();
  }

  #armIdleTimer(): void {
    clearTimeout(this.#idleTimer);
    this.#idleTimer = undefined;
    if (!this.#link || this.#closed) return;
    this.#idleTimer = setTimeout(() => {
      // Waits for a request in flight, then lets the Deco app have the slot.
      void this.#serial(async () => {
        const failure = this.#link?.failure;
        this.#dropLink();
        // A bye that arrived while idle: the app has the slot, so back off as above.
        if (holdsSession(failure)) this.#startBackoff();
        log.info("released the idle Deco session");
      });
    }, limits.sessionIdleReleaseMs);
    this.#idleTimer.unref();
  }

  // A request failed. If the link is dead, drop it; if the Deco app took the
  // session, back off instead of reconnecting at once and kicking it out.
  #afterFailure(link: DecoLink): void {
    const failure = link.failure;
    if (!failure) return;
    this.#dropLink();
    if (holdsSession(failure)) this.#startBackoff();
  }

  #startBackoff(): void {
    this.#backoffMs =
      this.#backoffMs === 0
        ? limits.appHoldsSessionBackoffMinMs
        : Math.min(this.#backoffMs * 2, limits.appHoldsSessionBackoffMaxMs);
    this.#blockedUntil = Date.now() + this.#backoffMs;
    log.warn(
      `the Deco app holds the session; backing off for ${Math.round(this.#backoffMs / 1000)} s`,
    );
  }

  async #ensureLink(): Promise<DecoLink> {
    if (this.#closed) throw new SessionUnavailableError("disconnected", "the session is closed");
    if (this.#link) {
      const failure = this.#link.failure;
      if (!failure) return this.#link;
      // Died while idle (bye, reboot, closed). The Deco ending an idle session
      // because the app took its slot means back off, not reconnect.
      this.#dropLink();
      if (holdsSession(failure)) this.#startBackoff();
    }
    return this.#login();
  }

  // One login attempt. The checks before it are the reasons not to try at all.
  async #login(): Promise<DecoLink> {
    const { email, password } = this.#config;
    const host = this.#host;
    if (this.#singleLogin && this.#hadLink) throw new SingleLoginEndedError();
    if (!host || !email || !password) {
      throw new SessionUnavailableError(
        "not_configured",
        "DECO_HOST, DECO_EMAIL and DECO_PASSWORD are not all set",
      );
    }
    const lock = loginLockRepo.get(this.#db);
    if (lock.locked) {
      throw new SessionUnavailableError(
        "login_locked",
        "logins are locked after a failed login; re-enter the password to unlock",
      );
    }
    if (this.#pendingHostKey) {
      throw new SessionUnavailableError(
        "host_key_changed",
        "the Deco's SSH host key changed; accept the new key to continue",
      );
    }
    const now = Date.now();
    if (this.#pausedUntil > now) {
      throw new SessionUnavailableError(
        "released_for_app",
        "released for the Deco app",
        this.#pausedUntil,
      );
    }
    if (this.#blockedUntil > now) {
      throw new SessionUnavailableError(
        "app_holds_session",
        "the Deco app holds the session",
        this.#blockedUntil,
      );
    }

    if (this.#lastAttemptAt + limits.lockedPortProbeGapMs > now) {
      throw new SessionUnavailableError(
        "reconnect_wait",
        "waiting before the next connection attempt",
        this.#lastAttemptAt + limits.lockedPortProbeGapMs,
      );
    }
    // The floor counts every attempt, successful or not, from its start and
    // again from its end (a firmware-check failure counts too).
    this.#lastAttemptAt = now;
    try {
      return await this.#connectOnce(host, email, password);
    } finally {
      this.#lastAttemptAt = Date.now();
    }
  }

  async #connectOnce(host: string, email: string, password: string): Promise<DecoLink> {
    const found = await this.#find(host);
    const tdp = found?.tdp;
    if (!found || !tdp) {
      this.#problem = "unreachable";
      throw new SessionUnavailableError("unreachable", "the Deco did not answer discovery");
    }
    if (!tdp.sshAccess) {
      this.#problem = "tls_only";
      throw new SessionUnavailableError("tls_only", "this Deco only accepts TLS, not SSH");
    }

    const pinnedHostKey = this.#pinned();
    // Saved before the password goes out: a process killed before the answer starts locked.
    try {
      loginLockRepo.beginAttempt(this.#db, Date.now());
    } catch (err) {
      log.error("could not record the login attempt; not logging in", err);
      throw new SessionUnavailableError(
        "disconnected",
        "could not record the login attempt, so no login was made",
      );
    }
    let link: DecoLink;
    try {
      link = await this.#connect({
        host: found.host,
        port: tdp.port,
        username: sshUsername(email, tdp.needAccountDigest),
        password,
        pinnedHostKey,
        tpsBanner: tdp.tpsBanner,
      });
    } catch (err) {
      if (this.#onLoginFailure(err)) this.#endAttempt();
      throw err;
    }
    this.#endAttempt();
    this.#problem = null;
    if (!pinnedHostKey && link.hostKey) {
      settingsRepo.set(this.#db, this.#hostKeySetting, link.hostKey, Date.now());
      log.info("pinned the Deco's SSH host key on first use");
    }
    this.#link = link;
    // Credentials were accepted: a single-login session never logs in again,
    // even if the firmware check below fails.
    this.#hadLink = true;
    try {
      await this.#checkFirmware(link);
    } catch (err) {
      this.#dropLink();
      // A bye right after the login: the app took the slot. Back off.
      if (holdsSession(err)) this.#startBackoff();
      throw err;
    }
    return link;
  }

  // False when a lock was due but could not be saved: the attempt marker must then stay, so
  // that a restart is locked too.
  #onLoginFailure(err: unknown): boolean {
    if (err instanceof AuthRejectedError) {
      // One failure sets the lock: no further login until the user re-enters
      // the password. Retrying risks locking the TP-Link account.
      return this.#lockLogins("the Deco rejected the login");
    }
    if (err instanceof SshConnectError && err.credentialsSent) {
      return this.#lockLogins("the login did not complete after the password was sent");
    }
    if (holdsSession(err)) {
      // The Deco said bye / refused us right after the login: the app holds
      // the one session. Back off instead of knocking again.
      this.#startBackoff();
    } else if (err instanceof HostKeyMismatchError) {
      this.#pendingHostKey = err.seen;
      log.error("the Deco's SSH host key changed; refusing until it is accepted");
    }
    return true;
  }

  #lockLogins(reason: string): boolean {
    try {
      loginLockRepo.set(this.#db, reason, Date.now());
    } catch (err) {
      log.error(`${reason}; logins are locked, but the lock could not be saved`, err);
      return false;
    }
    log.error(`${reason}; logins are locked`);
    return true;
  }

  #endAttempt(): void {
    try {
      loginLockRepo.endAttempt(this.#db);
    } catch (err) {
      log.error("could not clear the login attempt marker; the next start will be locked", err);
    }
  }

  // Compare the firmware with the version our evidence grades are tied to.
  // Any other version, or one we cannot read, makes the session read-only.
  async #checkFirmware(link: DecoLink): Promise<void> {
    const entry = getEntry("DEVICE_LIST_GET");
    if (!entry) throw new Error("DEVICE_LIST_GET is not in the registry");
    const reply = await link.request(entry.opcode);
    const parsed = deviceListResultSchema.safeParse(reply.result);
    const versions = parsed.success
      ? parsed.data.device_list.map((d) => d.software_ver).filter((v): v is string => !!v)
      : [];
    const master = parsed.success
      ? parsed.data.device_list.find((d) => d.role === "master")?.software_ver
      : undefined;
    this.#firmware = master ?? versions[0] ?? null;
    if (versions.length === 0) {
      this.#readOnlyReason = "the firmware version could not be read";
    } else if (versions.some((v) => v !== EXPECTED_FIRMWARE)) {
      this.#readOnlyReason = `firmware differs from the verified ${EXPECTED_FIRMWARE}`;
    } else {
      this.#readOnlyReason = null;
    }
    if (this.#readOnlyReason) log.warn(`session is read-only: ${this.#readOnlyReason}`);
  }
}
