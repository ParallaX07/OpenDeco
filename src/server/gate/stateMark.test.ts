// IPV4_SET through gate -> RouterPort (which wants the state check's mark) -> DecoSession ->
// real ssh2 -> the fake Deco: a normal job and its Revert are marked and sent.

import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from "vite-plus/test";
import { makeTempDb } from "../db/testDb.ts";
import { startFakeDeco, type FakeDeco } from "../deco/fake/index.ts";
import { createLivePort, type WriteBody } from "../deco/port.ts";
import { DecoSession } from "../deco/session.ts";
import { discover } from "../deco/tdp.ts";
import { overrideLimits } from "../testing/limits.ts";
import { createGate } from "./jobs.ts";
import { createLockout } from "./lockout.ts";

let fake: FakeDeco;
let t: ReturnType<typeof makeTempDb>;
let restoreLimits: () => void;
let session: DecoSession;

beforeAll(async () => {
  fake = await startFakeDeco();
});
afterAll(() => fake.stop());
beforeEach(() => {
  fake.resetState();
  t = makeTempDb();
  restoreLimits = overrideLimits({
    minRequestGapMs: 0,
    lockedPortProbeGapMs: 10,
    postWriteLockoutMs: 2_000,
    lockNeverClosedCutoffMs: 60,
    probeConnectTimeoutMs: 500,
    requestTimeoutMs: 2_000,
    wanPppoeSettleMs: 5,
    wanReadbackSettleMs: 10,
    rollbackCheckRetryMs: 10,
    rollbackCheckSettleMs: 30,
    wanPppoeCheckGapMs: 5,
    wanPppoeCheckTries: 3,
  });
});
afterEach(async () => {
  await session.close();
  restoreLimits();
  t.cleanup();
});

it("sends a checked IPV4_SET and its Revert", async () => {
  session = new DecoSession({
    db: t.db,
    config: { host: fake.host, email: fake.email, password: fake.password },
    discover: (host) => discover(host, { port: fake.tdpPort, timeoutMs: 1_000 }),
  });
  const port = createLivePort(session);
  const gate = createGate({
    db: t.db,
    mode: "fake",
    port,
    session,
    lockout: createLockout(),
    enabledAreas: ["wan"],
    connectivityCheck: async () => ({ checkedAt: 1, ok: true, steps: [] }),
  });
  const read = async () => ((await port.read("IPV4_GET")) as { wan: { enable_ping: boolean } }).wan;
  const was = (await read()).enable_ping;
  const ping = (enable_ping: boolean): WriteBody => ({
    operation: "set",
    params: { wan: { enable_ping } },
  });

  const job = await gate.submit({
    area: "wan",
    write: "IPV4_SET",
    read: "IPV4_GET",
    body: ping(!was),
    paths: ["wan.enable_ping"],
    disruptive: true,
    confirm: "wan",
    restore: () => ping(was),
  }).finished;
  expect(job).toMatchObject({ state: "done" });
  expect((await read()).enable_ping).toBe(!was);

  const reverted = await gate.revertChanges(job.id);
  expect(reverted).toMatchObject({ rollbackState: "reverted" });
  await gate.settled();
  expect((await read()).enable_ping).toBe(was);
  expect(gate.writesStopped()).toBeUndefined();
});
