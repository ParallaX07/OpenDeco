// The TMP transport: an SSH login, the `direct-tcpip` channel to the Deco's
// local TMP service (127.0.0.1:20002 on the Deco; opening it IS the
// connection, never send a type-1 CONNECT), ALLOC for the session token, and
// the PUSH / PUSH_ACK / PULL / PULL_ACK request exchange.
//
// Ported from our tools/ts-spike/spike.mjs and tools/probe/deco_probe.py, which
// follow t0mer/Atlantis internal/deco/tmp (session.go, appv2.go) and
// internal/deco/tmp/sshconn (Apache License 2.0, https://github.com/t0mer/Atlantis),
// and the ssh2 setup of PedroGrilo/tplink-deco-dashboard server/deco/tmp.ts (MIT
// License). Modified: ported from Go to TypeScript, host key pinned by SHA-256
// with a fixed algorithm order. See NOTICE and docs/reuse.md.
//
// Rules this file keeps:
// - request() runs the denylist before it frames anything. ALLOC is private.
// - One login attempt, never retried here. A rejected password is an
//   AuthRejectedError so session.ts can set the login lock.
// - Replies are matched by opcode AND txid; unsolicited pushes (0x4015 client
//   events, ...) are skipped, never treated as a reply.

import { createHash } from "node:crypto";
import net from "node:net";
import type { Duplex } from "node:stream";
import { Client, type Algorithms, type ClientChannel } from "ssh2";
import { limits } from "../limits.ts";
import { assertOpcodeAllowed } from "./denylist.ts";
import {
  type BizPacket,
  FrameError,
  FrameReader,
  MAX_BIZ_FRAGMENT,
  PT,
  TMP_CTRL,
  type TmpFrame,
  encodeBiz,
  encodeHeartbeat,
  encodeTmpData,
  parseBiz,
} from "./frame.ts";

// Opcode of the session-token allocation. Outside the business range on
// purpose: only this file's private ALLOC path may send it.
const OP_ALLOC = 0x0001;
const TMP_HOST = "127.0.0.1";
const TMP_PORT = 20002;
const TMP_ORIGIN_PORT = 54321;
// Business status byte: the opcode is not implemented on this firmware.
const STATUS_NOT_IMPLEMENTED = 12;
// Bye reasons that mean another admin (the Deco app) took the session:
// client limit, user count exceeded, kicked out (Atlantis the app).
const BYE_APP_HOLDS = new Set([3, 7, 16]);
const BYE_REASONS: Record<number, string> = {
  0: "no reason",
  2: "heartbeat timeout",
  3: "client limit",
  4: "system reboot",
  5: "wireless down",
  6: "system upgrade",
  7: "user count exceeded",
  8: "auth changed",
  16: "kicked out",
  17: "component changed",
};
const STATUS_NAMES: Record<number, string> = {
  2: "business type",
  3: "business version",
  4: "operation",
  5: "flags",
  6: "transaction id",
  7: "transaction crc32",
  8: "transaction total bytes",
  9: "transaction start byte",
  10: "token expired",
  11: "token alloc",
  12: "business failed",
};

const hex = (opcode: number) => `0x${opcode.toString(16).padStart(4, "0")}`;

// --- Errors ---

// True when host:port accepts a TCP connection and the SSH server greets us
// (its identification line, which it sends unprompted). We send nothing and
// never start the handshake: no auth, no login, so it is safe to repeat while
// the control port may be shut. A port that accepts and drops counts as shut.
export function probePort(host: string, port: number, timeoutMs: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.connect({ host, port });
    const done = (up: boolean) => {
      socket.destroy();
      resolve(up);
    };
    socket.setTimeout(timeoutMs, () => done(false));
    socket.once("data", () => done(true));
    socket.once("error", () => done(false));
    socket.once("close", () => done(false));
  });
}

export class TransportError extends Error {
  override name = "TransportError";
}

// The Deco rejected the login (ssh2 `client-authentication`). Never retry:
// the Deco counts failures. session.ts sets the login lock.
export class AuthRejectedError extends TransportError {
  override name = "AuthRejectedError";
}

// The host key differs from the pinned one. Raised before any password is sent.
export class HostKeyMismatchError extends TransportError {
  override name = "HostKeyMismatchError";
  readonly pinned: string;
  readonly seen: string;
  constructor(pinned: string, seen: string) {
    super("the Deco's SSH host key changed");
    this.pinned = pinned;
    this.seen = seen;
  }
}

// The Deco wants the TPS banner, which stock ssh2 cannot send (it always
// prefixes SSH-2.0-). Raised before connecting, so no login is attempted.
export class TpsBannerUnsupportedError extends TransportError {
  override name = "TpsBannerUnsupportedError";
}

// Connecting failed for another reason. `credentialsSent` says whether the
// password may already have gone out (then session.ts must not retry).
export class SshConnectError extends TransportError {
  override name = "SshConnectError";
  readonly credentialsSent: boolean;
  constructor(message: string, credentialsSent: boolean) {
    super(message);
    this.credentialsSent = credentialsSent;
  }
}

export class TransportClosedError extends TransportError {
  override name = "TransportClosedError";
}

// The Deco said bye. `appHoldsSession` is true when the Deco app took the slot.
export class DeviceByeError extends TransportError {
  override name = "DeviceByeError";
  readonly reason: number;
  readonly appHoldsSession: boolean;
  constructor(reason: number) {
    super(`the Deco closed the session (${BYE_REASONS[reason] ?? "unknown reason"})`);
    this.reason = reason;
    this.appHoldsSession = BYE_APP_HOLDS.has(reason);
  }
}

// The Deco refused the TMP session at association (client limit, another
// admin). Treated like a bye "client limit": the Deco app holds the session.
export class AssocRefusedError extends TransportError {
  override name = "AssocRefusedError";
  constructor() {
    super("the Deco refused the session");
  }
}

// True when the error means the Deco app (or another admin) holds the one
// session: the panel must back off, not retry.
export function holdsSession(err: unknown): boolean {
  return err instanceof AssocRefusedError || (err instanceof DeviceByeError && err.appHoldsSession);
}

export class RequestTimeoutError extends TransportError {
  override name = "RequestTimeoutError";
}

// An empty frame in place of a reply.
export class NakError extends TransportError {
  override name = "NakError";
}

// The stream broke the protocol (bad frame, unexpected packet type, bad JSON).
export class ProtocolError extends TransportError {
  override name = "ProtocolError";
}

// Non-zero business status byte in the reply header.
export class BusinessStatusError extends TransportError {
  override name = "BusinessStatusError";
  readonly opcode: number;
  readonly status: number;
  constructor(opcode: number, status: number) {
    super(`${hex(opcode)} failed: ${STATUS_NAMES[status] ?? "unknown"} error (${status})`);
    this.opcode = opcode;
    this.status = status;
  }
}

// Status 12: this firmware does not implement the opcode.
export class NotImplementedError extends BusinessStatusError {
  override name = "NotImplementedError";
  constructor(opcode: number) {
    super(opcode, STATUS_NOT_IMPLEMENTED);
  }
}

// `error_code` != 0 in the reply body (e.g. 1 "invalid args").
export class RouterRejectedError extends TransportError {
  override name = "RouterRejectedError";
  readonly opcode: number;
  readonly errorCode: number;
  constructor(opcode: number, errorCode: number, msg: string | undefined) {
    super(`${hex(opcode)} returned error_code ${errorCode}${msg ? `: ${msg}` : ""}`);
    this.opcode = opcode;
    this.errorCode = errorCode;
  }
}

// --- Host key and algorithms ---

// "SHA256:<unpadded base64>" of the key blob, like OpenSSH prints it.
export function hostKeyFingerprint(key: Uint8Array): string {
  return `SHA256:${createHash("sha256").update(key).digest("base64").replace(/=+$/, "")}`;
}

// Fixed client preference order, so the same key type is negotiated every time
// and the pin never flips between runs (the M4 offers ecdsa-sha2-nistp521 and
// ssh-rsa; which one wins is decided by this order, not by the library
// default). Modern first, `ssh-rsa` last for old Decos.
export const HOST_KEY_ALGORITHMS = [
  "ssh-ed25519",
  "ecdsa-sha2-nistp521",
  "ecdsa-sha2-nistp384",
  "ecdsa-sha2-nistp256",
  "rsa-sha2-512",
  "rsa-sha2-256",
  "ssh-rsa",
] as const;

// Modern defaults first, then what the app's JSch 0.1.54 negotiates (Atlantis
// sshconn): group14/group1 SHA-1 key exchange, CBC ciphers, hmac-sha1.
export const SSH_ALGORITHMS: Algorithms = {
  serverHostKey: [...HOST_KEY_ALGORITHMS],
  kex: [
    "curve25519-sha256",
    "ecdh-sha2-nistp256",
    "ecdh-sha2-nistp384",
    "ecdh-sha2-nistp521",
    "diffie-hellman-group14-sha256",
    "diffie-hellman-group14-sha1",
    "diffie-hellman-group1-sha1",
  ],
  cipher: [
    "aes128-ctr",
    "aes192-ctr",
    "aes256-ctr",
    "aes128-gcm@openssh.com",
    "aes256-gcm@openssh.com",
    "aes128-cbc",
    "aes192-cbc",
    "aes256-cbc",
    "3des-cbc",
  ],
  hmac: ["hmac-sha2-256", "hmac-sha2-512", "hmac-sha1"],
};

// The app's client ident (ssh2 adds the SSH-2.0- prefix itself).
const SSH_IDENT = "JSCH-0.1.54";

export type ConnectOptions = {
  host: string;
  port: number;
  username: string;
  password: string;
  // SHA-256 pin of the Deco's host key, or null on first use (trust on first
  // use: the key seen is returned in `hostKey` for the caller to store).
  pinnedHostKey: string | null;
  // TDP said the Deco wants the TPS banner. Unsupported: refuses before connecting.
  tpsBanner?: boolean;
};

export type AttachOptions = {
  hostKey?: string;
  requestTimeoutMs?: number;
  minRequestGapMs?: number;
};

export type TmpReply = { error_code?: number; msg?: string; result?: unknown };

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

type Waiter = { resolve: (payload: Buffer) => void; reject: (err: Error) => void };

export class Transport {
  // Fingerprint of the host key seen at login ("" when built over a bare stream).
  readonly hostKey: string;

  readonly #stream: Duplex;
  readonly #closeClient: () => void;
  readonly #reader = new FrameReader();
  readonly #inbox: Buffer[] = [];
  readonly #requestTimeoutMs: number;
  readonly #minGapMs: number;
  #waiter: Waiter | undefined;
  #failure: Error | undefined;
  #seq = 1;
  #txid = 0;
  #lastRequestEnd = 0;
  #queue: Promise<unknown> = Promise.resolve();
  // Opcodes of unsolicited pushes that were skipped (diagnostics only).
  readonly skippedPushes = new Set<number>();

  private constructor(stream: Duplex, closeClient: () => void, opts: AttachOptions) {
    this.#stream = stream;
    this.#closeClient = closeClient;
    this.hostKey = opts.hostKey ?? "";
    this.#requestTimeoutMs = opts.requestTimeoutMs ?? limits.requestTimeoutMs;
    this.#minGapMs = opts.minRequestGapMs ?? limits.minRequestGapMs;
    stream.on("data", (chunk: Buffer) => this.#onData(chunk));
    stream.on("error", () => this.#fail(new TransportClosedError("the TMP channel failed")));
    stream.on("close", () => this.#fail(new TransportClosedError("the TMP channel closed")));
  }

  // Logs in once, opens the TMP channel and allocates the session token.
  static async connect(opts: ConnectOptions): Promise<Transport> {
    if (opts.tpsBanner) {
      throw new TpsBannerUnsupportedError(
        "the Deco wants the TPS SSH banner, which this build cannot send",
      );
    }
    const { client, channel, hostKey } = await openChannel(opts);
    const transport = new Transport(channel, () => client.end(), { hostKey });
    client.on("error", (err) => transport.#fail(new TransportClosedError(err.message)));
    client.on("close", () =>
      transport.#fail(new TransportClosedError("the SSH connection closed")),
    );
    try {
      await transport.#alloc();
    } catch (err) {
      transport.close();
      throw err;
    }
    return transport;
  }

  // Builds a transport over an already-open stream and allocates the token.
  // For tests (the stream is the TMP byte pipe) and for the fake Deco.
  static async attach(stream: Duplex, opts: AttachOptions = {}): Promise<Transport> {
    const transport = new Transport(stream, () => {}, opts);
    try {
      await transport.#alloc();
    } catch (err) {
      transport.close();
      throw err;
    }
    return transport;
  }

  // Why the transport is unusable, or undefined while it is open.
  get failure(): Error | undefined {
    return this.#failure;
  }

  // Sends one read or write. `body` is the full request object; with no body
  // the request is a read: `{"config_version": <ms>}`. The denylist runs first.
  // Resolves with the parsed reply body, after `error_code` was checked.
  async request(
    opcode: number,
    body?: Record<string, unknown>,
    // Longer than the transport's own, for the few reads the app waits longer for.
    timeoutMs: number = this.#requestTimeoutMs,
  ): Promise<TmpReply> {
    assertOpcodeAllowed(opcode);
    const bytes = Buffer.from(JSON.stringify(body ?? { config_version: Date.now() }));
    const run = this.#queue.then(async () => {
      const reply = await this.#exchange(opcode, bytes, timeoutMs);
      return this.#parseReply(opcode, reply);
    });
    this.#queue = run.catch(() => undefined);
    return run;
  }

  close(): void {
    this.#fail(new TransportClosedError("the transport was closed"));
    this.#stream.destroy();
    this.#closeClient();
  }

  // --- internals ---

  async #alloc(): Promise<void> {
    const token = await this.#exchange(OP_ALLOC, Buffer.alloc(0));
    // The token is never used again or logged; an empty one means ALLOC failed.
    if (token.length === 0) throw new ProtocolError("ALLOC returned no token");
  }

  #parseReply(opcode: number, data: Buffer): TmpReply {
    let doc: unknown;
    try {
      doc = JSON.parse(data.toString("utf8"));
    } catch {
      throw new ProtocolError(`${hex(opcode)} reply is not JSON`);
    }
    if (doc === null || typeof doc !== "object" || Array.isArray(doc)) {
      throw new ProtocolError(`${hex(opcode)} reply is not an object`);
    }
    const reply = doc as TmpReply;
    if (reply.error_code) throw new RouterRejectedError(opcode, reply.error_code, reply.msg);
    return reply;
  }

  #send(opcode: number, ptype: number, txid: number, body?: Buffer, offset?: number): void {
    const packet = encodeBiz({ opcode, ptype, txid, body, offset });
    this.#stream.write(encodeTmpData(packet, this.#seq++));
  }

  // PUSH the request, then collect the reply: PUSH_ACK then PULL at 0, or
  // PULL_ACK straight away, chunks pulled by offset.
  async #exchange(
    opcode: number,
    body: Buffer,
    timeoutMs = this.#requestTimeoutMs,
  ): Promise<Buffer> {
    if (body.length > MAX_BIZ_FRAGMENT) throw new ProtocolError("request body is too large");
    const gap = this.#lastRequestEnd + this.#minGapMs - Date.now();
    if (gap > 0) await sleep(gap);
    const deadline = Date.now() + timeoutMs;
    const txid = this.#txid;
    this.#txid = (this.#txid + 1) & 0xffff;
    try {
      this.#send(opcode, PT.PUSH, txid, body);
      let data = Buffer.alloc(0);
      for (;;) {
        const payload = await this.#take(deadline, opcode);
        if (payload.length === 0) throw new NakError(`${hex(opcode)} was refused (NAK)`);
        let packet: BizPacket;
        try {
          packet = parseBiz(payload);
        } catch (err) {
          throw new ProtocolError(err instanceof FrameError ? err.message : "bad packet");
        }
        if (packet.txid !== txid || packet.opcode !== opcode) {
          this.skippedPushes.add(packet.opcode);
          continue;
        }
        if (packet.err === STATUS_NOT_IMPLEMENTED) throw new NotImplementedError(opcode);
        if (packet.err !== 0) throw new BusinessStatusError(opcode, packet.err);
        if (packet.ptype === PT.PUSH_ACK) {
          this.#send(opcode, PT.PULL, txid, undefined, 0);
          continue;
        }
        if (packet.ptype !== PT.PULL_ACK) {
          throw new ProtocolError(`${hex(opcode)}: unexpected packet type ${packet.ptype}`);
        }
        if (packet.total > limits.maxReplyBytes) {
          throw new ProtocolError(`${hex(opcode)}: reply of ${packet.total} bytes is too large`);
        }
        data = Buffer.concat([data, packet.body]);
        if (packet.total === 0 || data.length >= packet.total) return data;
        this.#send(opcode, PT.PULL, txid, undefined, data.length);
      }
    } finally {
      this.#lastRequestEnd = Date.now();
    }
  }

  // The next data payload, waiting no later than `deadline`.
  #take(deadline: number, opcode: number): Promise<Buffer> {
    const queued = this.#inbox.shift();
    if (queued) return Promise.resolve(queued);
    if (this.#failure) return Promise.reject(this.#failure);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => {
          this.#waiter = undefined;
          reject(new RequestTimeoutError(`${hex(opcode)} timed out`));
        },
        Math.max(0, deadline - Date.now()),
      );
      this.#waiter = {
        resolve: (payload) => {
          clearTimeout(timer);
          resolve(payload);
        },
        reject: (err) => {
          clearTimeout(timer);
          reject(err);
        },
      };
    });
  }

  #onData(chunk: Buffer): void {
    let frames: TmpFrame[];
    try {
      frames = this.#reader.push(chunk);
    } catch (err) {
      this.#fail(new ProtocolError(err instanceof FrameError ? err.message : "bad frame"));
      return;
    }
    for (const frame of frames) {
      if (frame.kind === "data") {
        const waiter = this.#waiter;
        if (waiter) {
          this.#waiter = undefined;
          waiter.resolve(frame.payload);
        } else {
          this.#inbox.push(frame.payload);
        }
      } else if (frame.ctrl === TMP_CTRL.HEARTBEAT) {
        this.#stream.write(encodeHeartbeat());
      } else if (frame.ctrl === TMP_CTRL.BYE) {
        this.#fail(new DeviceByeError(frame.reason));
        return;
      } else if (frame.ctrl === TMP_CTRL.ASSOC_REFUSE) {
        this.#fail(new AssocRefusedError());
        return;
      }
    }
  }

  // The first failure wins. A reply that arrived before it still counts: the
  // inbox is served before a waiting request sees the failure.
  #fail(err: Error): void {
    this.#failure ??= err;
    const waiter = this.#waiter;
    this.#waiter = undefined;
    waiter?.reject(this.#failure);
  }
}

type Opened = { client: Client; channel: ClientChannel; hostKey: string };

// Connects, logs in with ONE password attempt and opens the TMP channel.
function openChannel(opts: ConnectOptions): Promise<Opened> {
  return new Promise((resolve, reject) => {
    const client = new Client();
    let hostKey = "";
    let mismatch: HostKeyMismatchError | undefined;
    let handshaken = false;
    let ready = false;
    let settled = false;
    let forwardTimer: ReturnType<typeof setTimeout> | undefined;
    const fail = (err: Error) => {
      clearTimeout(forwardTimer);
      if (settled) return;
      settled = true;
      client.end();
      reject(err);
    };

    client.on("handshake", () => {
      handshaken = true;
    });
    client.on("error", (err: Error & { level?: string }) => {
      if (mismatch) return fail(mismatch);
      if (err.level === "client-authentication") {
        return fail(new AuthRejectedError("the Deco rejected the login"));
      }
      fail(new SshConnectError(`SSH failed: ${err.message}`, handshaken && !ready));
    });
    client.on("close", () => {
      if (mismatch) return fail(mismatch);
      fail(
        new SshConnectError(
          "the SSH connection closed before login finished",
          handshaken && !ready,
        ),
      );
    });
    client.on("ready", () => {
      ready = true;
      // Small request/reply frames: without this, Nagle plus the peer's delayed
      // ACK add ~40 ms to every hop.
      client.setNoDelay(true);
      forwardTimer = setTimeout(() => {
        // credentialsSent false: the login was accepted, so no login lock.
        fail(new SshConnectError("the TMP channel did not open in time", false));
        client.destroy();
      }, limits.sshForwardTimeoutMs);
      client.forwardOut(TMP_HOST, TMP_ORIGIN_PORT, TMP_HOST, TMP_PORT, (err, channel) => {
        clearTimeout(forwardTimer);
        if (err)
          return fail(new SshConnectError(`could not open the TMP channel: ${err.message}`, false));
        if (settled) return channel.destroy();
        settled = true;
        resolve({ client, channel, hostKey });
      });
    });

    client.connect({
      host: opts.host,
      port: opts.port,
      username: opts.username,
      password: opts.password,
      readyTimeout: limits.sshReadyTimeoutMs,
      tryKeyboard: false,
      ident: SSH_IDENT,
      algorithms: SSH_ALGORITHMS,
      hostVerifier: (key: Buffer) => {
        hostKey = hostKeyFingerprint(key);
        if (opts.pinnedHostKey && opts.pinnedHostKey !== hostKey) {
          mismatch = new HostKeyMismatchError(opts.pinnedHostKey, hostKey);
          return false;
        }
        return true;
      },
    });
  });
}
