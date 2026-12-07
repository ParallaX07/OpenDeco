import { deflateSync } from "node:zlib";
import { describe, expect, it } from "vite-plus/test";
import {
  FrameError,
  FrameReader,
  PT,
  TMP_CRC_PLACEHOLDER,
  crc32,
  encodeBiz,
  encodeHeartbeat,
  encodeTmpData,
  parseBiz,
} from "./frame.ts";

// Vectors produced by tools/probe/deco_probe.py (byte-identical to pydeco-tmp,
// see tools/probe/test_framing.py). If these change, framing has drifted.
const BODY = Buffer.from('{"config_version":1}');
const VECTORS = {
  biz: "0102400602000007a9ef831f00000014000000007b22636f6e6669675f76657273696f6e223a317d",
  tmp5: "010105000028000000000003c82f71130102400602000007a9ef831f00000014000000007b22636f6e6669675f76657273696f6e223a317d",
  alloc: "01010500001400000000000150384e940102000102000000000000000000000000000000",
  pull: "0101050000140000000000046e93e0b50102401204000009000000000000000000000064",
};

describe("frame encoding", () => {
  it("matches the probe's business packet and TMP frame bytes", () => {
    const biz = encodeBiz({ opcode: 0x4006, ptype: PT.PUSH, txid: 7, body: BODY });
    expect(biz.toString("hex")).toBe(VECTORS.biz);
    expect(encodeTmpData(biz, 3).toString("hex")).toBe(VECTORS.tmp5);
  });

  it("encodes the empty-body ALLOC and a PULL at an offset like the probe", () => {
    const alloc = encodeBiz({ opcode: 1, ptype: PT.PUSH, txid: 0 });
    expect(encodeTmpData(alloc, 1).toString("hex")).toBe(VECTORS.alloc);
    const pull = encodeBiz({ opcode: 0x4012, ptype: PT.PULL, txid: 9, offset: 100 });
    expect(encodeTmpData(pull, 4).toString("hex")).toBe(VECTORS.pull);
  });

  it("CRC equals Zoogara's closed form (zero CRC field, seed 0xE63EB2DE)", () => {
    const frame = encodeTmpData(
      encodeBiz({ opcode: 0x4006, ptype: PT.PUSH, txid: 7, body: BODY }),
      3,
    );
    const zeroed = Buffer.from(frame);
    zeroed.writeUInt32BE(0, 12);
    expect(frame.readUInt32BE(12)).toBe(crc32(zeroed, 0xe63eb2de));
  });

  it("uses the placeholder while computing the CRC", () => {
    const frame = encodeTmpData(Buffer.from("x"), 1);
    const withPlaceholder = Buffer.from(frame);
    withPlaceholder.writeUInt32BE(TMP_CRC_PLACEHOLDER, 12);
    expect(frame.readUInt32BE(12)).toBe(crc32(withPlaceholder));
  });

  it("lays out the business header", () => {
    const p = parseBiz(encodeBiz({ opcode: 0x4012, ptype: 2, txid: 9, body: Buffer.from("{}") }));
    expect([p.opcode, p.ptype, p.txid, p.total, p.offset, p.err]).toEqual([0x4012, 2, 9, 2, 0, 0]);
    expect(p.body.toString()).toBe("{}");
  });

  it("refuses oversized bodies and short packets", () => {
    expect(() => encodeBiz({ opcode: 1, ptype: 2, txid: 0, body: Buffer.alloc(9000) })).toThrow(
      FrameError,
    );
    expect(() => parseBiz(Buffer.alloc(5))).toThrow(FrameError);
    expect(encodeHeartbeat()).toEqual(Buffer.from([1, 1, 4, 0]));
  });
});

describe("FrameReader", () => {
  const frame = (payload: Buffer, seq = 1) => encodeTmpData(payload, seq);

  it("reassembles frames split across chunks and handles control frames between them", () => {
    const a = frame(Buffer.from("hello"), 1);
    const b = frame(Buffer.from("world!"), 2);
    const all = Buffer.concat([Buffer.from([1, 1, 4, 0]), a, Buffer.from([1, 1, 6, 16]), b]);
    const r = new FrameReader();
    const got = [
      ...r.push(all.subarray(0, 7)),
      ...r.push(all.subarray(7, 30)),
      ...r.push(all.subarray(30)),
    ];
    expect(got.map((f) => f.kind)).toEqual(["control", "data", "control", "data"]);
    expect(got[0]).toMatchObject({ ctrl: 4 });
    expect(got[2]).toMatchObject({ ctrl: 6, reason: 16 });
    expect(got[1]).toMatchObject({ payload: Buffer.from("hello"), seq: 1 });
    expect(got[3]).toMatchObject({ payload: Buffer.from("world!"), seq: 2 });
  });

  it("reports an empty data frame as an empty payload (NAK)", () => {
    const [nak] = new FrameReader().push(frame(Buffer.alloc(0)));
    expect(nak).toMatchObject({ kind: "data", payload: Buffer.alloc(0) });
  });

  it("rejects a corrupted checksum, bad version and unknown control code", () => {
    const bad = frame(Buffer.from("hello"));
    bad[bad.length - 1] ^= 0xff;
    expect(() => new FrameReader().push(bad)).toThrow(/checksum/);
    expect(() => new FrameReader().push(Buffer.from([2, 1, 4, 0]))).toThrow(FrameError);
    expect(() => new FrameReader().push(Buffer.from([1, 1, 9, 0]))).toThrow(/control/);
  });

  it("inflates a compressed payload", () => {
    const f = frame(deflateSync(Buffer.from("compressed body")));
    f[6] = 1;
    f.writeUInt32BE(TMP_CRC_PLACEHOLDER, 12);
    f.writeUInt32BE(crc32(f), 12);
    expect(new FrameReader().push(f)[0]).toMatchObject({ payload: Buffer.from("compressed body") });
  });
});
