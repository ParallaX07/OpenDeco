import { describe, expect, it } from "vite-plus/test";
import { DeniedOpcodeError } from "./denylist.ts";
import { PT } from "./frame.ts";
import { emptyFrame, makePeer, replyFrame } from "./tmpTestPeer.ts";
import {
  BusinessStatusError,
  DeviceByeError,
  NakError,
  NotImplementedError,
  RequestTimeoutError,
  RouterRejectedError,
  Transport,
  TpsBannerUnsupportedError,
} from "./transport.ts";

const OP_CLIENTS = 0x4012;
const OP_DEVICES = 0x400f;
const OPTS = { minRequestGapMs: 0, requestTimeoutMs: 500 };
const doc = (result: unknown) => JSON.stringify({ error_code: 0, result });

describe("Transport requests (in-memory peer)", () => {
  it("answers a direct PULL_ACK, skipping heartbeats and pushes with another txid or opcode", async () => {
    const peer = makePeer((p, reply) => {
      reply(Buffer.from([1, 1, 4, 0])); // heartbeat
      reply(replyFrame({ opcode: 0x4015, txid: 99, body: "{}" })); // client-event push
      reply(replyFrame({ opcode: OP_CLIENTS, txid: p.txid + 7, body: '{"stale":1}' })); // same op, other txid
      reply(replyFrame({ opcode: OP_DEVICES, txid: p.txid, body: '{"wrong":1}' })); // same txid, other op
      reply(replyFrame({ opcode: p.opcode, txid: p.txid, body: doc({ ok: true }) }));
    });
    const t = await Transport.attach(peer.stream, OPTS);
    expect(await t.request(OP_CLIENTS)).toEqual({ error_code: 0, result: { ok: true } });
    expect(t.skippedPushes).toEqual(new Set([OP_CLIENTS, 0x4015, OP_DEVICES]));
    t.close();
  });

  it("handles PUSH_ACK then PULL at offset 0, and pulls further chunks by offset", async () => {
    const full = doc({ list: "x".repeat(40) });
    const cut = 30;
    const peer = makePeer((p, reply) => {
      if (p.ptype === PT.PUSH) {
        reply(replyFrame({ opcode: p.opcode, txid: p.txid, ptype: PT.PUSH_ACK }));
      } else if (p.offset === 0) {
        reply(
          replyFrame({
            opcode: p.opcode,
            txid: p.txid,
            body: full.slice(0, cut),
            total: full.length,
          }),
        );
      } else {
        reply(
          replyFrame({
            opcode: p.opcode,
            txid: p.txid,
            body: full.slice(cut),
            total: full.length,
            offset: cut,
          }),
        );
      }
    });
    const t = await Transport.attach(peer.stream, OPTS);
    expect((await t.request(OP_CLIENTS)).result).toEqual({ list: "x".repeat(40) });
    const pulls = peer.received.filter((p) => p.ptype === PT.PULL);
    expect(pulls.map((p) => p.offset)).toEqual([0, cut]);
    t.close();
  });

  it("sends a read as {config_version} with no params, and a write body as given", async () => {
    const peer = makePeer((p, reply) =>
      reply(replyFrame({ opcode: p.opcode, txid: p.txid, body: doc({}) })),
    );
    const t = await Transport.attach(peer.stream, OPTS);
    await t.request(OP_CLIENTS);
    await t.request(0x401b, { operation: "write", params: { enable: true } });
    const [read, write] = peer.received.filter((p) => p.opcode !== 1);
    const readBody = JSON.parse(read!.body.toString());
    expect(Object.keys(readBody)).toEqual(["config_version"]);
    expect(JSON.parse(write!.body.toString())).toEqual({
      operation: "write",
      params: { enable: true },
    });
    t.close();
  });

  it("maps business status 12 to NotImplementedError and other statuses to a typed error", async () => {
    const peer = makePeer((p, reply) =>
      reply(replyFrame({ opcode: p.opcode, txid: p.txid, err: p.opcode === OP_CLIENTS ? 12 : 10 })),
    );
    const t = await Transport.attach(peer.stream, OPTS);
    await expect(t.request(OP_CLIENTS)).rejects.toBeInstanceOf(NotImplementedError);
    const other = await t.request(OP_DEVICES).catch((e: unknown) => e);
    expect(other).toBeInstanceOf(BusinessStatusError);
    expect(other).not.toBeInstanceOf(NotImplementedError);
    expect((other as BusinessStatusError).status).toBe(10);
    t.close();
  });

  it("rejects an empty frame as a NAK and a non-zero error_code as RouterRejectedError", async () => {
    const peer = makePeer((p, reply) => {
      if (p.opcode === OP_CLIENTS) reply(emptyFrame());
      else
        reply(
          replyFrame({
            opcode: p.opcode,
            txid: p.txid,
            body: '{"error_code":1,"msg":"invalid args"}',
          }),
        );
    });
    const t = await Transport.attach(peer.stream, OPTS);
    await expect(t.request(OP_CLIENTS)).rejects.toBeInstanceOf(NakError);
    const e = (await t.request(OP_DEVICES).catch((x: unknown) => x)) as RouterRejectedError;
    expect(e).toBeInstanceOf(RouterRejectedError);
    expect(e.errorCode).toBe(1);
    t.close();
  });

  it("times out without a reply, then still works", async () => {
    let silent = true;
    const peer = makePeer((p, reply) => {
      if (!silent) reply(replyFrame({ opcode: p.opcode, txid: p.txid, body: doc({ n: 1 }) }));
    });
    const t = await Transport.attach(peer.stream, { ...OPTS, requestTimeoutMs: 40 });
    await expect(t.request(OP_CLIENTS)).rejects.toBeInstanceOf(RequestTimeoutError);
    silent = false;
    expect((await t.request(OP_DEVICES)).result).toEqual({ n: 1 });
    t.close();
  });

  it("reports a bye as DeviceByeError, flagging the app taking the session", async () => {
    const peer = makePeer((_p, reply) => reply(Buffer.from([1, 1, 6, 16])));
    const t = await Transport.attach(peer.stream, OPTS);
    const e = (await t.request(OP_CLIENTS).catch((x: unknown) => x)) as DeviceByeError;
    expect(e).toBeInstanceOf(DeviceByeError);
    expect(e.appHoldsSession).toBe(true);
    expect(t.failure).toBe(e);
    await expect(t.request(OP_DEVICES)).rejects.toBeInstanceOf(DeviceByeError);
  });

  it("serializes concurrent requests and keeps the gap between them", async () => {
    let inFlight = 0;
    let maxInFlight = 0;
    const times: number[] = [];
    const peer = makePeer((p, reply) => {
      inFlight++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      times.push(Date.now());
      setTimeout(() => {
        inFlight--;
        reply(replyFrame({ opcode: p.opcode, txid: p.txid, body: doc({}) }));
      }, 10);
    });
    const t = await Transport.attach(peer.stream, { minRequestGapMs: 60, requestTimeoutMs: 500 });
    await Promise.all([t.request(OP_CLIENTS), t.request(OP_DEVICES), t.request(OP_CLIENTS)]);
    expect(maxInFlight).toBe(1);
    // reply takes ~10 ms, so consecutive sends are at least ~50 ms apart
    expect(times[2]! - times[1]!).toBeGreaterThanOrEqual(45);
    expect(times[1]! - times[0]!).toBeGreaterThanOrEqual(45);
    t.close();
  });
});

describe("Transport safety", () => {
  it("refuses a denied opcode before framing anything, and ALLOC is not reachable", async () => {
    const peer = makePeer((p, reply) =>
      reply(replyFrame({ opcode: p.opcode, txid: p.txid, body: doc({}) })),
    );
    const t = await Transport.attach(peer.stream, OPTS);
    const sentBefore = peer.received.length;
    await expect(t.request(0x401d)).rejects.toBeInstanceOf(DeniedOpcodeError); // FW_UPDATE
    await expect(t.request(0x0001)).rejects.toBeInstanceOf(DeniedOpcodeError); // ALLOC
    await expect(t.request(0x8001)).rejects.toBeInstanceOf(DeniedOpcodeError); // debug range
    expect(peer.received.length).toBe(sentBefore);
    t.close();
  });

  it("refuses the TPS banner before it connects", async () => {
    await expect(
      Transport.connect({
        host: "127.0.0.1",
        port: 1,
        username: "u",
        password: "p",
        pinnedHostKey: null,
        tpsBanner: true,
      }),
    ).rejects.toBeInstanceOf(TpsBannerUnsupportedError);
  });
});
