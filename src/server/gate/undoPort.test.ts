// An undo (automatic revert or Revert) against the fake Deco when the control port is shut,
// the link is dead or reconnect_wait runs: it waits and is sent once, never given up.

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vite-plus/test";
import { makeTempDb } from "../db/testDb.ts";
import { DEFAULT_BEHAVIOR, startFakeDeco, type FakeDeco } from "../deco/fake/index.ts";
import { loadFixtures } from "../deco/fake/fixtures.ts";
import { createLivePort } from "../deco/port.ts";
import { getEntry } from "../deco/registry.ts";
import { DecoSession } from "../deco/session.ts";
import { discover } from "../deco/tdp.ts";
import { writeJobsRepo } from "../repos/writeJobsRepo.ts";
import { overrideLimits } from "../testing/limits.ts";
import { createGate, type Gate, type WriteSpec } from "./jobs.ts";
import { createLockout } from "./lockout.ts";

const FIXTURE = loadFixtures().reads.get(0x401a) as Record<string, unknown>;

let fake: FakeDeco;
let t: ReturnType<typeof makeTempDb>;
let restoreLimits: () => void;
const sessions: DecoSession[] = [];
const gates: Gate[] = [];

const LIMITS = {
  minRequestGapMs: 0,
  lockedPortProbeGapMs: 20,
  lockNeverClosedCutoffMs: 60,
  postWriteLockoutMs: 3_000,
  probeConnectTimeoutMs: 500,
  requestTimeoutMs: 2_000,
  rollbackConfirmMs: 60_000,
  rollbackCheckRetryMs: 20,
  rollbackBootGraceMs: 60_000,
};
const tune = (over: Partial<typeof LIMITS> = {}) => {
  restoreLimits();
  restoreLimits = overrideLimits({ ...LIMITS, ...over });
};

beforeAll(async () => {
  fake = await startFakeDeco();
});
afterAll(() => fake.stop());
beforeEach(() => {
  fake.set({ ...DEFAULT_BEHAVIOR });
  fake.resetStats();
  fake.resetState();
  t = makeTempDb();
  restoreLimits = overrideLimits(LIMITS);
  (getEntry("AUTO_LED_SET") as { rollback?: boolean }).rollback = true;
});
afterEach(async () => {
  for (const g of gates.splice(0)) g.dispose();
  for (const s of sessions.splice(0)) await s.close();
  delete (getEntry("AUTO_LED_SET") as { rollback?: boolean }).rollback;
  restoreLimits();
  t.cleanup();
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (fn: () => boolean, ms = 4_000) => {
  const end = Date.now() + ms;
  while (!fn()) {
    if (Date.now() > end) throw new Error("timed out");
    await sleep(5);
  }
};
const row = (id: number) => writeJobsRepo.get(t.db, id)!;
const led = () => (fake.readState(0x401a) as { enable: boolean }).enable;

function setup() {
  const session = new DecoSession({
    db: t.db,
    config: { host: fake.host, email: fake.email, password: fake.password },
    discover: (host) => discover(host, { port: fake.tdpPort, timeoutMs: 300 }),
  });
  sessions.push(session);
  const port = createLivePort(session);
  const ended: string[][] = [];
  const gate = createGate({
    db: t.db,
    mode: "fake",
    port,
    session,
    lockout: createLockout(),
    enabledAreas: ["led"],
    allowUnverified: true,
    connectivityCheck: async () => ({ checkedAt: 1, ok: true, steps: [] }),
    onJobEnd: (reads) => ended.push(reads),
  });
  gates.push(gate);
  return { gate, session, port, ended };
}

const spec = (): WriteSpec => ({
  area: "led",
  write: "AUTO_LED_SET",
  read: "AUTO_LED_GET",
  body: { operation: "set", params: { ...FIXTURE, enable: !FIXTURE.enable } },
  paths: ["enable"],
  restore: (snap) => ({ operation: "set", params: snap as Record<string, unknown> }),
});

// A done, watched write whose countdown has started.
async function watched(gate: Gate) {
  const { jobId, finished } = gate.submit(spec());
  expect((await finished).state).toBe("done");
  await until(() => row(jobId).rollbackDeadline !== null);
  return jobId;
}

async function undone(jobId: number) {
  await until(() => row(jobId).rollbackJobId !== null);
  const id = row(jobId).rollbackJobId!;
  await until(() => ["done", "failed"].includes(row(id).state));
  expect(row(id).error).toBeNull();
  expect(row(id).state).toBe("done");
  expect(led()).toBe(FIXTURE.enable);
  await sleep(100);
  expect(fake.stats.writes).toBe(2); // the change and its undo, each sent once
}

// Longer than the session's reconnect floor and the settle of the change.
const SHUT_MS = 600;
async function shut(s: ReturnType<typeof setup>) {
  fake.shutPort(SHUT_MS);
  await until(() => s.session.status().state !== "connected");
}

describe("an undo when the Deco cannot be reached at once", () => {
  it("a Revert with a dead link and a shut port waits for the port and is sent once", async () => {
    const s = setup();
    const id = await watched(s.gate);
    await shut(s);
    await s.gate.revertChanges(id);
    await undone(id);
    expect(s.gate.writesStopped()).toBeUndefined();
    // the job-end hook names what the change and its undo affected
    expect(s.ended).toEqual([
      expect.arrayContaining(["AUTO_LED_GET"]),
      expect.arrayContaining(["AUTO_LED_GET"]),
    ]);
  });

  it("undoing() holds from the Revert until its line check is over", async () => {
    const s = setup();
    const id = await watched(s.gate);
    expect(s.gate.undoing()).toBe(false);
    await s.gate.revertChanges(id);
    expect(s.gate.undoing()).toBe(true);
    await s.gate.settled();
    expect(s.gate.undoing()).toBe(false);
  });

  it("a port that stays shut ends the undo after one window: nothing sent, writes stopped", async () => {
    tune({ postWriteLockoutMs: 300 });
    const s = setup();
    const id = await watched(s.gate);
    fake.shutPort(5_000);
    await until(() => s.session.status().state !== "connected");
    const t0 = Date.now();
    await s.gate.revertChanges(id);
    await until(() => s.gate.writesStopped() !== undefined);
    expect(Date.now() - t0).toBeLessThan(1_500);
    expect(fake.stats.writes).toBe(1);
    fake.shutPort(0);
  });

  it("a timeout revert due while the port is shut waits for it", async () => {
    tune({ rollbackConfirmMs: 100 });
    const s = setup();
    const id = await watched(s.gate);
    await shut(s);
    await undone(id);
    expect(row(id).rollbackReason).toBe("timeout");
  });

  it("a boot revert after a restart, with no link and a shut port, waits for it", async () => {
    tune({ rollbackConfirmMs: 100 });
    const first = setup();
    const id = await watched(first.gate);
    first.gate.dispose(); // the server goes down before the deadline
    await first.session.close();
    await sleep(150);
    fake.shutPort(SHUT_MS);
    await setup().gate.resume();
    await undone(id);
    expect(row(id).rollbackReason).toBe("boot");
  });

  it("an undo that meets reconnect_wait waits it out", async () => {
    tune({ lockedPortProbeGapMs: 300 });
    const s = setup();
    const id = await watched(s.gate);
    fake.dropConnections();
    await sleep(350);
    await s.port.read("AUTO_LED_GET"); // a fresh login starts the reconnect floor
    fake.dropConnections();
    await until(() => s.session.status().state === "reconnect_wait", 250);
    await s.gate.revertChanges(id);
    await undone(id);
  });

  it("a live link costs no extra delay", async () => {
    tune({ lockedPortProbeGapMs: 1_000, lockNeverClosedCutoffMs: 10 });
    const s = setup();
    const id = await watched(s.gate);
    const t0 = Date.now();
    await s.gate.revertChanges(id);
    await until(() => led() === FIXTURE.enable);
    expect(Date.now() - t0).toBeLessThan(700);
  });

  it.each([
    ["a rejected login", { rejectLogins: true }, "login_locked"],
    ["a changed host key", { hostKeySet: "b" as const }, "host_key_changed"],
  ])("%s ends the undo at once: nothing sent, writes stopped", async (_what, change, state) => {
    tune({ lockedPortProbeGapMs: 1_000, lockNeverClosedCutoffMs: 10 });
    const s = setup();
    const id = await watched(s.gate);
    await sleep(1_100);
    fake.set(change);
    fake.dropConnections();
    await until(() => s.session.status().state !== "connected");
    const t0 = Date.now();
    await s.gate.revertChanges(id);
    await until(() => s.gate.writesStopped() !== undefined);
    expect(Date.now() - t0).toBeLessThan(800);
    expect(s.session.status().state).toBe(state);
    expect(row(row(id).rollbackJobId!).state).toBe("failed");
    expect(fake.stats.writes).toBe(1);
  });
});
