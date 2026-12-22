import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vite-plus/test";
import { DeniedOpcodeError } from "./denylist.ts";
import { DEFAULT_BEHAVIOR, startFakeDeco, type FakeDeco } from "./fake/index.ts";
import { overrideLimits } from "../testing/limits.ts";
import { loadFixtures } from "./fake/fixtures.ts";
import { PT } from "./frame.ts";
import { EXPECTED_FIRMWARE } from "./registry.ts";
import { discover } from "./tdp.ts";
import { emptyFrame, makePeer, replyFrame } from "./tmpTestPeer.ts";
import {
  AssocRefusedError,
  AuthRejectedError,
  BusinessStatusError,
  DeviceByeError,
  HostKeyMismatchError,
  SshConnectError,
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

// Real ssh2 against the fake Deco (src/server/deco/fake): SSH login, the
// direct-tcpip channel, ALLOC and every reply path.
describe("Transport over SSH (fake Deco)", () => {
  let fake: FakeDeco;
  const fixtures = loadFixtures();
  const open: Transport[] = [];
  let restoreLimits: () => void;

  beforeAll(async () => {
    fake = await startFakeDeco();
  });
  afterAll(() => fake.stop());
  beforeEach(() => {
    fake.set({ ...DEFAULT_BEHAVIOR });
    fake.resetStats();
    restoreLimits = overrideLimits({ minRequestGapMs: 0, requestTimeoutMs: 2_000 });
  });
  afterEach(() => {
    restoreLimits();
    for (const t of open.splice(0)) t.close();
  });

  const connect = async (over: Partial<Parameters<typeof Transport.connect>[0]> = {}) => {
    const t = await Transport.connect({
      host: fake.host,
      port: fake.sshPort,
      username: fake.username,
      password: fake.password,
      pinnedHostKey: null,
      ...over,
    });
    open.push(t);
    return t;
  };

  it("gives up on a channel that never opens after the login, not as a rejected login", async () => {
    restoreLimits();
    restoreLimits = overrideLimits({ sshForwardTimeoutMs: 100 });
    fake.set({ silentForward: true });
    await expect(connect()).rejects.toMatchObject({
      name: "SshConnectError",
      credentialsSent: false,
    });
  });

  it("logs in once with the app's ident, takes the ALLOC token and reads", async () => {
    const t = await connect();
    // The fixed host-key order wins ecdsa over ssh-rsa, whatever else is offered.
    expect(t.hostKey).toBe(fake.hostKeys.a.ecdsa);
    expect(t.hostKey).not.toBe(fake.hostKeys.a.rsa);
    expect(fake.stats).toMatchObject({
      clientSoftware: "JSCH-0.1.54",
      authAttempts: 1,
      logins: 1,
      channels: 1,
      requests: { 1: 1 },
    });
    const reply = await t.request(OP_DEVICES);
    const list = (reply.result as { device_list: { software_ver: string }[] }).device_list;
    expect(list.map((d) => d.software_ver)).toEqual([EXPECTED_FIRMWARE, EXPECTED_FIRMWARE]);
    expect(fake.stats.requests[OP_DEVICES]).toBe(1);
  });

  it("accepts the pinned key and reads the same result in direct PULL_ACK mode", async () => {
    fake.set({ pushMode: "direct" });
    const t = await connect({ pinnedHostKey: fake.hostKeys.a.ecdsa });
    expect((await t.request(OP_DEVICES)).result).toEqual(fixtures.reads.get(OP_DEVICES));
  });

  it("reads a reply larger than one frame, in both modes, and in tiny chunks", async () => {
    const want = fixtures.reads.get(OP_CLIENTS);
    for (const [pushMode, chunkSize] of [
      ["ack", 8156],
      ["direct", 8156],
      ["ack", 1000],
      ["direct", 777],
    ] as const) {
      fake.set({ pushMode, chunkSize });
      const t = await connect();
      expect((await t.request(OP_CLIENTS)).result).toEqual(want);
      t.close();
    }
  });

  it("skips unsolicited pushes and replies with another txid", async () => {
    fake.set({ unsolicitedPushes: true });
    const t = await connect();
    expect((await t.request(OP_DEVICES)).result).toEqual(fixtures.reads.get(OP_DEVICES));
    expect(t.skippedPushes.has(0x4015)).toBe(true);
    expect((await t.request(OP_CLIENTS)).result).toEqual(fixtures.reads.get(OP_CLIENTS));
  });

  it("maps status 12 to NotImplementedError, a NAK to NakError and error_code to RouterRejectedError", async () => {
    fake.set({ absentOpcodes: [0x4006], nakOpcodes: [OP_DEVICES], rejectOpcodes: { 0x4010: 7 } });
    const t = await connect();
    await expect(t.request(0x4006)).rejects.toBeInstanceOf(NotImplementedError);
    await expect(t.request(OP_DEVICES)).rejects.toBeInstanceOf(NakError);
    await expect(t.request(0x4010)).rejects.toMatchObject({ errorCode: 7 });
    // A real opcode with no fixture is "not implemented" too.
    await expect(t.request(0x400d)).rejects.toBeInstanceOf(NotImplementedError);
    // The link survives all of that.
    expect((await t.request(0x401a)).result).toEqual(fixtures.reads.get(0x401a));
  });

  it("answers a write with the envelope, and 'invalid args' without it", async () => {
    const t = await connect();
    await expect(t.request(0x401b, { enable: false })).rejects.toMatchObject({ errorCode: 1 });
    expect(fake.stats.writes).toBe(0);
    await t.request(0x401b, { operation: "write", params: { enable: false } });
    expect(fake.stats.writes).toBe(1);
  });

  it("times out when the Deco stays silent", async () => {
    restoreLimits();
    restoreLimits = overrideLimits({ minRequestGapMs: 0, requestTimeoutMs: 250 });
    fake.set({ silentOpcodes: [OP_DEVICES] });
    const t = await connect();
    await expect(t.request(OP_DEVICES)).rejects.toBeInstanceOf(RequestTimeoutError);
  });

  it("a wrong password is one attempt and an AuthRejectedError", async () => {
    await expect(connect({ password: "wrong" })).rejects.toBeInstanceOf(AuthRejectedError);
    expect(fake.stats).toMatchObject({ authAttempts: 1, authFailures: 1, logins: 0, channels: 0 });
  });

  it("hanging up after the password is an SshConnectError that says credentials went out", async () => {
    fake.set({ closeAfterPassword: true });
    const err = await connect().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SshConnectError);
    expect(err).toMatchObject({ credentialsSent: true });
    expect(fake.stats.authAttempts).toBe(1);
  });

  it("a Deco that stalls after the password hits the ready timeout, credentials sent", async () => {
    restoreLimits();
    restoreLimits = overrideLimits({ minRequestGapMs: 0, sshReadyTimeoutMs: 300 });
    fake.set({ stallAfterPassword: true });
    const err = await connect().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SshConnectError);
    expect(err).toMatchObject({ credentialsSent: true });
    expect(fake.stats.authAttempts).toBe(1);
  });

  it("refuses a changed host key before any password is sent", async () => {
    const pinned = fake.hostKeys.b.ecdsa;
    const err = await connect({ pinnedHostKey: pinned }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(HostKeyMismatchError);
    expect(err).toMatchObject({ pinned, seen: fake.hostKeys.a.ecdsa });
    expect(fake.stats.connections).toBe(1);
    expect(fake.stats.authAttempts).toBe(0);

    // A firmware update swaps the keys: the old pin now fails the same way.
    fake.set({ hostKeySet: "b" });
    fake.resetStats();
    await expect(connect({ pinnedHostKey: fake.hostKeys.a.ecdsa })).rejects.toBeInstanceOf(
      HostKeyMismatchError,
    );
    expect(fake.stats.authAttempts).toBe(0);
    const ok = await connect({ pinnedHostKey: fake.hostKeys.b.ecdsa });
    expect(ok.hostKey).toBe(fake.hostKeys.b.ecdsa);
  });

  it("a bye in answer to a read is a DeviceByeError that says the app holds the session", async () => {
    const t = await connect();
    fake.set({ bye: { reason: 16, on: "request" } });
    const err = await t.request(OP_DEVICES).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(DeviceByeError);
    expect(err).toMatchObject({ reason: 16, appHoldsSession: true });
    expect(t.failure).toBe(err);
  });

  it("a bye or a refusal at ALLOC fails the connect, flagged as the app holding the session", async () => {
    fake.set({ bye: { reason: 3, on: "alloc" } });
    await expect(connect()).rejects.toMatchObject({ appHoldsSession: true });
    fake.set({ bye: undefined, assocRefuse: true });
    await expect(connect()).rejects.toBeInstanceOf(AssocRefusedError);
  });

  it("refuses connections inside the lockout window after a write, then lets them in", async () => {
    fake.set({ lockoutMs: 600, lockoutCloseAfterMs: 150 });
    const t = await connect();
    await t.request(0x401b, { operation: "write", params: { enable: true } });
    // The Deco hangs up soon after the write.
    await expect.poll(() => fake.openConnections()).toBe(0);
    const refused = await connect().catch((e: unknown) => e);
    expect(refused).toBeInstanceOf(SshConnectError);
    expect(refused).toMatchObject({ credentialsSent: false });
    expect(fake.stats.refusedConnections).toBe(1);
    expect(fake.stats.authAttempts).toBe(1); // only the first login

    await expect
      .poll(
        async () =>
          connect().then(
            () => true,
            () => false,
          ),
        { timeout: 3_000 },
      )
      .toBe(true);
  });
});

describe("TDP against the fake Deco", () => {
  let fake: FakeDeco;
  beforeAll(async () => {
    fake = await startFakeDeco();
  });
  afterAll(() => fake.stop());
  beforeEach(() => fake.set({ ...DEFAULT_BEHAVIOR }));

  it("answers with the M4 reply and the fake's own SSH port", async () => {
    const info = await discover(fake.host, { port: fake.tdpPort, timeoutMs: 1_000 });
    expect(info).toMatchObject({
      model: "M4R",
      sshAccess: true,
      port: fake.sshPort,
      needAccountDigest: true,
      tpsBanner: false,
    });
  });

  it("stays silent on request, and overrides merge into the reply", async () => {
    fake.set({ tdpSilent: true });
    expect(
      await discover(fake.host, { port: fake.tdpPort, timeoutMs: 200, retryAfterMs: 100 }),
    ).toBeNull();
    fake.set({ tdpSilent: false, tdpOverrides: { banner_type: 1 } });
    expect((await discover(fake.host, { port: fake.tdpPort, timeoutMs: 1_000 }))?.tpsBanner).toBe(
      true,
    );
  });
});
