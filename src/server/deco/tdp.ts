// TDP: the UDP discovery the Deco app sends before it connects (port 20002).
// The reply says which port speaks TMP, how to form the username, whether the
// SSH banner must be TPS, and whether the Deco is TLS-only.
//
// Ported from our tools/ts-spike/spike.mjs and tools/probe/deco_probe.py, which
// follow t0mer/Atlantis internal/deco/tmp/tdp (Apache License 2.0,
// https://github.com/t0mer/Atlantis). Modified: ported from Go to TypeScript.
// See NOTICE and docs/reuse.md.

import { createHash, randomInt } from "node:crypto";
import dgram from "node:dgram";
import { isIP } from "node:net";
import { tdpResultSchema, type TdpResult } from "../../shared/schemas/tdp.ts";
import { limits } from "../limits.ts";
import { TMP_CRC_PLACEHOLDER, crc32 } from "./frame.ts";

export const TDP_PORT = 20002;
const TDP_VERSION = 2;
const TDP_OPCODE_DISCOVER = 1;
const TDP_FLAG_UNICAST = 0x21;
const TDP_HEADER_LEN = 16;
// Port to use when neither `tpap.port` nor `tmp_port` is given.
const FALLBACK_SSH_PORT = 22;
const BROADCAST = "255.255.255.255";

export class TdpError extends Error {
  override name = "TdpError";
}

export type TdpInfo = {
  model: string | undefined;
  role: string | undefined;
  // False when the Deco is TLS-only (tpap has pake or noc): SSH is closed.
  sshAccess: boolean;
  port: number;
  // True: the SSH username is the SHA-1 hex of the email.
  needAccountDigest: boolean;
  // True: the SSH banner must start with TPS- instead of SSH-.
  tpsBanner: boolean;
  raw: TdpResult;
};

function checksum(packet: Buffer): number {
  const copy = Buffer.from(packet);
  copy.writeUInt32BE(TMP_CRC_PLACEHOLDER, 12);
  return crc32(copy);
}

export function buildTdpRequest(serial: number): Buffer {
  const b = Buffer.alloc(TDP_HEADER_LEN);
  b[0] = TDP_VERSION;
  b.writeUInt16BE(TDP_OPCODE_DISCOVER, 2);
  b[6] = TDP_FLAG_UNICAST;
  b.writeUInt32BE(serial >>> 0, 8);
  b.writeUInt32BE(checksum(b), 12);
  return b;
}

// Checks the serial, the CRC and `error_code`, and returns the `result` object.
export function parseTdpReply(b: Buffer, serial: number): TdpResult {
  if (b.length < TDP_HEADER_LEN || b[0] !== TDP_VERSION || b.readUInt32BE(8) !== serial >>> 0) {
    throw new TdpError("reply does not match the request");
  }
  if (b.readUInt32BE(12) !== checksum(b)) throw new TdpError("reply checksum mismatch");
  const length = b.readUInt16BE(4);
  if (TDP_HEADER_LEN + length > b.length) throw new TdpError("truncated reply");
  let envelope: unknown;
  try {
    envelope = JSON.parse(b.subarray(TDP_HEADER_LEN, TDP_HEADER_LEN + length).toString("utf8"));
  } catch {
    throw new TdpError("reply is not JSON");
  }
  const env = (envelope ?? {}) as { error_code?: number; result?: unknown };
  if (env.error_code) throw new TdpError(`device returned error_code ${env.error_code}`);
  const parsed = tdpResultSchema.safeParse(env.result ?? {});
  if (!parsed.success) throw new TdpError("reply result has an unexpected shape");
  return parsed.data;
}

export function deriveTdpInfo(raw: TdpResult): TdpInfo {
  const tpap = raw.tpap ?? null;
  const tlsOnly = tpap !== null && (tpap.pake != null || tpap.noc != null);
  return {
    model: raw.device_model,
    role: raw.role,
    sshAccess: !tlsOnly,
    port: tpap?.port || raw.tmp_port?.[0] || FALLBACK_SSH_PORT,
    needAccountDigest: raw.need_account_digest === true,
    tpsBanner: raw.banner_type === 1 || raw.ssh_banner_type === 1,
    raw,
  };
}

// The SSH username: the TP-Link ID email, lowercased, as the app sends it;
// its SHA-1 hex when TDP says `need_account_digest`.
export function sshUsername(email: string, needAccountDigest: boolean): string {
  const normalized = email.trim().toLowerCase();
  return needAccountDigest ? createHash("sha1").update(normalized).digest("hex") : normalized;
}

export type DiscoverOptions = {
  port?: number;
  timeoutMs?: number;
  retryAfterMs?: number;
};

// Sends the discovery datagram (one retry) and resolves with the derived info,
// or null when nothing valid answers in time. Stray datagrams are ignored.
export function discover(host: string, opts: DiscoverOptions = {}): Promise<TdpInfo | null> {
  const port = opts.port ?? TDP_PORT;
  const timeoutMs = opts.timeoutMs ?? limits.tdpTimeoutMs;
  const retryAfterMs = opts.retryAfterMs ?? limits.tdpRetryAfterMs;
  return new Promise((resolve) => {
    const socket = dgram.createSocket("udp4");
    const serial = randomInt(1 << 28);
    const request = buildTdpRequest(serial);
    let finished = false;
    const finish = (value: TdpInfo | null) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      clearTimeout(retry);
      socket.close();
      resolve(value);
    };
    const timer = setTimeout(() => finish(null), timeoutMs);
    const retry = setTimeout(() => {
      if (!finished) socket.send(request, port, host, () => {});
    }, retryAfterMs);
    socket.on("error", () => finish(null));
    // A unicast probe is answered from the Deco's own address: ignore anyone else.
    const unicast = isIP(host) !== 0 && host !== BROADCAST;
    socket.on("message", (message, rinfo) => {
      if (unicast && rinfo.address !== host) return;
      try {
        finish(deriveTdpInfo(parseTdpReply(message, serial)));
      } catch {
        // not our reply: keep waiting
      }
    });
    socket.send(request, port, host, (err) => {
      if (err) finish(null);
    });
  });
}
