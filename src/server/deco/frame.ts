// TMP framing: the type-5 data frame and the "business v2" packet inside it.
//
// Ported from our own tools/ts-spike/spike.mjs and tools/probe/deco_probe.py
// (byte-identical to mthsg/pydeco-tmp, CRC equal to Zoogara/deco-network-optimize's
// closed form), with frame validation and the control frames (heartbeat, bye)
// adapted from t0mer/Atlantis internal/deco/tmp/frame.go and appv2.go
// (Apache License 2.0, https://github.com/t0mer/Atlantis). Modified: ported
// from Go to TypeScript. See NOTICE and docs/reuse.md.
//
// All integers are big-endian. This file is pure: it never touches a socket.

import { crc32 as zlibCrc32, inflateSync } from "node:zlib";
import { limits } from "../limits.ts";

// While the CRC is computed, the CRC field holds this value (the app).
export const TMP_CRC_PLACEHOLDER = 0x5a6b7c8d;

// TMP control codes (second-to-last byte of the 4-byte base header).
export const TMP_CTRL = {
  ASSOC_REQUEST: 1,
  ASSOC_ACCEPT: 2,
  ASSOC_REFUSE: 3,
  HEARTBEAT: 4,
  DATA: 5,
  BYE: 6,
} as const;

// Business v2 packet types.
export const PT = { PUSH: 2, PUSH_ACK: 3, PULL: 4, PULL_ACK: 5 } as const;

const TMP_VERSION = [1, 1] as const;
const BASE_HEADER_LEN = 4;
const DATA_HEADER_LEN = 16;
const BIZ_HEADER_LEN = 20;
const BIZ_VERSION = [1, 2] as const;
const FLAG_COMPRESSED = 1;
// ceiling: the length field is 16 bits, so a frame carries at most 65535 bytes.
const MAX_FRAME_PAYLOAD = 0xffff;
// ceiling: largest body slice per business packet in the app
// (the app). Our requests are tiny, so we never fragment.
export const MAX_BIZ_FRAGMENT = 8156;

export class FrameError extends Error {
  override name = "FrameError";
}

export function crc32(buf: Uint8Array, seed = 0): number {
  return zlibCrc32(buf, seed) >>> 0;
}

// The 4-byte keep-alive reply to a device heartbeat.
export function encodeHeartbeat(): Buffer {
  return Buffer.from([...TMP_VERSION, TMP_CTRL.HEARTBEAT, 0]);
}

// TMP type-5 data frame around `payload`.
export function encodeTmpData(payload: Uint8Array, seq: number): Buffer {
  if (payload.length > MAX_FRAME_PAYLOAD) {
    throw new FrameError(`payload of ${payload.length} bytes exceeds ${MAX_FRAME_PAYLOAD}`);
  }
  const header = Buffer.alloc(DATA_HEADER_LEN);
  header[0] = TMP_VERSION[0];
  header[1] = TMP_VERSION[1];
  header[2] = TMP_CTRL.DATA;
  header.writeUInt16BE(payload.length, 4);
  header.writeUInt32BE(seq >>> 0, 8);
  header.writeUInt32BE(TMP_CRC_PLACEHOLDER, 12);
  const frame = Buffer.concat([header, payload]);
  frame.writeUInt32BE(crc32(frame), 12);
  return frame;
}

export type BizPacket = {
  opcode: number;
  ptype: number;
  // Status byte of the reply header. 12 = business failed / not implemented.
  err: number;
  txid: number;
  crc: number;
  // Length of the whole body (not just this fragment).
  total: number;
  offset: number;
  body: Buffer;
};

export function encodeBiz(p: {
  opcode: number;
  ptype: number;
  txid: number;
  body?: Uint8Array;
  offset?: number;
}): Buffer {
  const body = p.body ?? Buffer.alloc(0);
  if (body.length > MAX_BIZ_FRAGMENT) {
    throw new FrameError(`body of ${body.length} bytes exceeds ${MAX_BIZ_FRAGMENT}`);
  }
  const header = Buffer.alloc(BIZ_HEADER_LEN);
  header[0] = BIZ_VERSION[0];
  header[1] = BIZ_VERSION[1];
  header.writeUInt16BE(p.opcode, 2);
  header[4] = p.ptype;
  header.writeUInt16BE(p.txid, 6);
  header.writeUInt32BE(body.length ? crc32(body) : 0, 8);
  header.writeUInt32BE(body.length, 12);
  header.writeUInt32BE(p.offset ?? 0, 16);
  return Buffer.concat([header, body]);
}

export function parseBiz(payload: Buffer): BizPacket {
  if (payload.length < BIZ_HEADER_LEN) {
    throw new FrameError(`business packet of ${payload.length} bytes is too short`);
  }
  if (payload[0] !== BIZ_VERSION[0] || payload[1] !== BIZ_VERSION[1]) {
    throw new FrameError("not a business v2 packet");
  }
  return {
    opcode: payload.readUInt16BE(2),
    ptype: payload[4]!,
    err: payload[5]!,
    txid: payload.readUInt16BE(6),
    crc: payload.readUInt32BE(8),
    total: payload.readUInt32BE(12),
    offset: payload.readUInt32BE(16),
    body: payload.subarray(BIZ_HEADER_LEN),
  };
}

export type TmpFrame =
  // Control frame (association, heartbeat, bye): no payload.
  | { kind: "control"; ctrl: number; reason: number }
  // Data frame. An empty payload is a NAK.
  | { kind: "data"; payload: Buffer; seq: number; err: number };

// Incremental reader: feed it socket chunks, get whole frames back. Throws a
// FrameError on a bad version, unknown control code or checksum; the stream is
// then out of sync and must be dropped.
export class FrameReader {
  #buf: Buffer = Buffer.alloc(0);

  push(chunk: Buffer): TmpFrame[] {
    this.#buf = Buffer.concat([this.#buf, chunk]);
    const frames: TmpFrame[] = [];
    for (;;) {
      const frame = this.#next();
      if (!frame) return frames;
      frames.push(frame);
    }
  }

  #next(): TmpFrame | undefined {
    const b = this.#buf;
    if (b.length < BASE_HEADER_LEN) return undefined;
    if (b[0] !== TMP_VERSION[0] || b[1] !== TMP_VERSION[1]) {
      throw new FrameError(`unsupported TMP version ${b[0]}.${b[1]}`);
    }
    const ctrl = b[2]!;
    if (ctrl !== TMP_CTRL.DATA) {
      if (ctrl < TMP_CTRL.ASSOC_REQUEST || ctrl > TMP_CTRL.BYE) {
        throw new FrameError(`unknown TMP control code ${ctrl}`);
      }
      this.#buf = b.subarray(BASE_HEADER_LEN);
      return { kind: "control", ctrl, reason: b[3]! };
    }
    if (b.length < DATA_HEADER_LEN) return undefined;
    const length = b.readUInt16BE(4);
    if (b.length < DATA_HEADER_LEN + length) return undefined;
    const frame = Buffer.from(b.subarray(0, DATA_HEADER_LEN + length));
    this.#buf = b.subarray(DATA_HEADER_LEN + length);

    const received = frame.readUInt32BE(12);
    frame.writeUInt32BE(TMP_CRC_PLACEHOLDER, 12);
    if (crc32(frame) !== received) throw new FrameError("frame checksum mismatch");

    let payload = frame.subarray(DATA_HEADER_LEN);
    if (frame[6]! & FLAG_COMPRESSED) {
      try {
        payload = inflateSync(payload, { maxOutputLength: limits.maxReplyBytes });
      } catch {
        throw new FrameError("compressed payload is invalid or too large");
      }
    }
    return { kind: "data", payload, seq: frame.readUInt32BE(8), err: frame[7]! };
  }
}
