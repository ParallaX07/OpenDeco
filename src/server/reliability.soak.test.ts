// Soak: the server stack (Hono app, session, gate, reads) against a fault-injecting fake Deco.
// Time is accelerated by shrinking the limits 1000 times, so 1 ms here is 1 s of panel use:
// one screen poll every 30 ms is the client's 30 s cadence. I/O timeouts are not shrunk.
//
// The fault schedule is seeded (SOAK_SEED), and every check is an invariant that holds whatever
// the machine's timing: the Deco's request rate, each write job ending once and sent once, one
// login attempt per rejection, and old data always marked old.
//
// SOAK_HOURS sets the simulated hours (default 1; `vp run perf:soak` runs 6).

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vite-plus/test";
import { clientsViewSchema } from "../shared/schemas/clients.ts";
import { jobStartedSchema } from "../shared/schemas/ipv6.ts";
import { ledViewSchema } from "../shared/schemas/nodes.ts";
import { overviewViewSchema } from "../shared/schemas/overview.ts";
import { statusSchema } from "../shared/schemas/status.ts";
import { wifiViewSchema } from "../shared/schemas/wifi.ts";
import { makeTempDb } from "./db/testDb.ts";
import { DEFAULT_BEHAVIOR, startFakeDeco, type FakeDeco } from "./deco/fake/index.ts";
import { getEntry } from "./deco/registry.ts";
import { limits } from "./limits.ts";
import { loginLockRepo } from "./repos/loginLockRepo.ts";
import { IN_FLIGHT, writeJobsRepo } from "./repos/writeJobsRepo.ts";
import { overrideLimits } from "./testing/limits.ts";
import { panelStack, rng } from "./testing/soak.ts";

const HOURS = Number(process.env.SOAK_HOURS ?? 1);
const SEED = Number(process.env.SOAK_SEED ?? 20261223);
const OP_ALLOC = 0x0001;
const OP_LED_GET = getEntry("AUTO_LED_GET")!.opcode;
const OP_LED_SET = getEntry("AUTO_LED_SET")!.opcode;
const OP_NODES = getEntry("DEVICE_LIST_GET")!.opcode;
const SCREENS = [
  ["/api/overview", overviewViewSchema],
  ["/api/clients", clientsViewSchema],
  ["/api/led", ledViewSchema],
  ["/api/wifi", wifiViewSchema],
] as const;
const TERMINAL = ["done", "failed", "restored"];

let fake: FakeDeco;
let t: ReturnType<typeof makeTempDb>;
let restoreLimits: () => void;
let stack: Awaited<ReturnType<typeof panelStack>>;
// Every request the fake saw, and when the test disturbed the link or changed something.
let seen: { opcode: number; at: number; writing: boolean }[] = [];
// A write job reads what it is about to change, every time: not a screen's polling.
let writing = false;
let disturbed: number[] = [];
// Every LED_SET the fake received, tagged with the job the gate was running (writes are
// serialized, so at most one) and whether that job had moved on to its restore.
let ledSends: { jobId: number | undefined; restore: boolean }[] = [];
// Armed for the next LED_SET itself (not the reads before it).
let onWrite: "handled" | "unhandled" | undefined;

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, Math.max(0, ms)));
const disturb = () => void disturbed.push(performance.now());
const count = (opcode: number) => fake.stats.requests[opcode] ?? 0;

beforeAll(async () => {
  fake = await startFakeDeco();
});
afterAll(() => fake.stop());
beforeEach(async () => {
  restoreLimits = overrideLimits({
    fastPollMs: 30,
    slowPollMs: 300,
    staleServeMaxMs: 600,
    readFailureBackoffMs: 10,
    minRequestGapMs: 3,
    lockedPortProbeGapMs: 5,
    lockNeverClosedCutoffMs: 25,
    // A wait for real I/O (login, read-back), so shrunk only as far as that allows.
    postWriteLockoutMs: 1_000,
    probeConnectTimeoutMs: 200,
    requestTimeoutMs: 250,
    tdpTimeoutMs: 500,
    tdpRetryAfterMs: 200,
    appHoldsSessionBackoffMinMs: 30,
    appHoldsSessionBackoffMaxMs: 600,
    sessionIdleReleaseMs: 120,
    releaseForAppPauseMs: 600,
    loginUnlockMinWaitMs: 0,
  });
  fake.set({ ...DEFAULT_BEHAVIOR });
  fake.resetStats();
  fake.resetState();
  seen = [];
  ledSends = [];
  disturbed = [];
  onWrite = undefined;
  writing = false;
  fake.set({
    onRequest: (opcode) => {
      seen.push({ opcode, at: performance.now(), writing });
      if (opcode === OP_ALLOC) disturb();
      if (opcode === OP_LED_SET) {
        const running = writeJobsRepo.listByStates(t.db, IN_FLIGHT.slice(1));
        const job = running.length === 1 ? running[0] : undefined;
        ledSends.push({ jobId: job?.id, restore: job?.restoreAttempted ?? false });
      }
      if (opcode === OP_LED_SET && onWrite) {
        fake.behavior.dropNextRequest = onWrite;
        onWrite = undefined;
      }
    },
  });
  t = makeTempDb();
  stack = await panelStack(t.db, fake);
});
afterEach(async () => {
  await stack.close();
  restoreLimits();
  t.cleanup();
});

const status = async () => statusSchema.parse(await (await stack.api("/api/status")).json()).deco;
const locked = () => loginLockRepo.get(t.db).locked;

// One screen GET, checked: data older than its cache window is never called fresh.
async function view(path: (typeof SCREENS)[number][0]) {
  const schema = SCREENS.find((s) => s[0] === path)![1];
  const asked = Date.now();
  const res = await stack.api(path);
  if (res.status === 503) {
    const body = (await res.json()) as { session?: { state?: string } };
    expect(body.session?.state).toEqual(expect.any(String));
    return null;
  }
  expect(res.status, path).toBe(200);
  const body = schema.parse(await res.json());
  expect(body.readAt).toBeLessThanOrEqual(Date.now());
  if (!body.stale) {
    expect(body.readAt, `${path} fresh but old`).toBeGreaterThanOrEqual(
      asked - limits.slowPollMs - 5,
    );
  }
  return body;
}

// Waits until `path` is fresh again: the panel recovered on its own. Every read behind it done
// since the call counts too: on a busy machine the first of them can be past its (shrunk) cache
// window before the last one is in, so the screen as a whole would never be called fresh.
async function recovered(path: (typeof SCREENS)[number][0] = "/api/overview") {
  const from = Date.now();
  for (;;) {
    const body = await view(path);
    if (body && (!body.stale || body.readAt > from)) return body;
    if (Date.now() > from + 10_000) throw new Error(`no recovery: ${(await status()).state}`);
    await sleep(10);
  }
}

// The login is locked: nothing may try again, whatever is asked. Then the user re-enters the
// password, which is the only way out.
async function whileLockedThenUnlock() {
  const attempts = fake.stats.authAttempts;
  for (let i = 0; i < 4; i++) {
    expect((await status()).state).toBe("login_locked");
    for (const [path] of SCREENS) {
      const body = await view(path);
      if (body)
        expect(Date.now() - body.readAt >= limits.slowPollMs ? body.stale : true).toBe(true);
    }
    const write = await stack.api("/api/led/save", { method: "POST", body: { mode: "off" } });
    if (write.status === 202) await stack.gate.settled();
    await sleep(20);
  }
  expect(fake.stats.authAttempts, "a login while locked").toBe(attempts);
  disturb();
  const res = await stack.api("/api/session/unlock-login", {
    method: "POST",
    body: { password: fake.password, confirmedInApp: true },
  });
  expect(res.status).toBe(200);
}

// The panel cannot reach the Deco at all: what it shows is the last read, with its time, marked
// stale once its window passed.
async function outage() {
  const before = await recovered();
  const start = Date.now();
  disturb();
  fake.shutPort(60_000);
  await sleep(limits.slowPollMs + 30);
  for (let i = 0; i < 2; i++) {
    const body = await view("/api/overview");
    expect(body, "cached data is still served").not.toBeNull();
    expect(body!.stale).toBe(true);
    expect(body!.readAt).toBeLessThanOrEqual(start);
    expect(body!.readAt).toBeGreaterThanOrEqual(before.readAt);
    expect((await status()).state).not.toBe("connected");
    await sleep(40);
  }
  disturb();
  fake.shutPort(0);
  await recovered();
}

async function clearStop() {
  const stop = stack.gate.writesStopped();
  if (!stop) return;
  const res = await stack.api("/api/gate/clear-writes-stopped", {
    method: "POST",
    body: { jobId: stop.jobId, confirm: "clear" },
  });
  expect(res.status).toBe(200);
}

const tally = { jobs: 0, done: 0, failed: 0, restored: 0, rejections: 0, outages: 0, faults: 0 };

// Submits `n` LED changes at once, waits for the queue, and holds each job to one terminal
// state. checkSends() holds each to its sends.
async function writeLed(n: number) {
  const current = await view("/api/led");
  if (!current || !("mode" in current)) return;
  // The one switch run on the M4: Always On <-> Scheduled Off.
  const mode = current.mode === "on" ? "scheduled" : "on";
  writing = true;
  const replies = await Promise.all(
    Array.from({ length: n }, async () =>
      stack.api("/api/led/save", { method: "POST", body: { mode } }),
    ),
  );
  const ids: number[] = [];
  for (const res of replies) {
    if (res.status === 202) ids.push(jobStartedSchema.parse(await res.json()).jobId);
    else expect([409, 503]).toContain(res.status);
  }
  await stack.gate.settled();
  writing = false;
  const rows = ids.map((id) => writeJobsRepo.get(t.db, id)!);
  for (const row of rows) {
    expect(TERMINAL, `job ${row.id} ended as ${row.state}`).toContain(row.state);
    tally[row.state as "done" | "failed" | "restored"]++;
  }
  tally.jobs += rows.length;
}

// Job by job: sent at most once (exactly once when done), plus at most one restore send and
// only when that job attempted a restore. Never a send that belongs to no job.
function checkSends() {
  expect(ledSends.length).toBe(count(OP_LED_SET));
  expect(ledSends.filter((s) => s.jobId === undefined)).toEqual([]);
  for (const row of writeJobsRepo.listAfter(t.db, 0)) {
    const mine = ledSends.filter((s) => s.jobId === row.id);
    const forward = mine.filter((s) => !s.restore).length;
    expect(forward, `job ${row.id} sends`).toBeLessThanOrEqual(1);
    if (row.state === "done") expect(forward, `job ${row.id} done unsent`).toBe(1);
    expect(mine.length - forward, `job ${row.id} restore sends`).toBeLessThanOrEqual(
      row.restoreAttempted ? 1 : 0,
    );
  }
}

// Each read, on an undisturbed link, goes to the Deco no more than once per cache window, and no
// two requests or logins are closer than the gaps in limits.ts. Times are taken on arrival, so
// a stall of the machine can bunch up two requests sent far enough apart: 1 in 100 may be early.
// A panel that ignored a gap would break it all the time.
function checkRate() {
  const early: string[] = [];
  const ttl = (opcode: number) => (opcode === OP_NODES ? limits.fastPollMs : limits.slowPollMs);
  const fast = new Set(
    ["CLIENT_LIST_GET", "CLIENT_LIST_SPEED_GET", "DEVICE_LIST_SPEED_GET", "INTERNET_GET"].map(
      (n) => getEntry(n)!.opcode,
    ),
  );
  const last = new Map<number, { at: number; writing: boolean }>();
  let prev = -Infinity;
  let login = -Infinity;
  for (const r of seen) {
    if (r.opcode === OP_ALLOC) {
      expect(r.at - login, "logins too close").toBeGreaterThanOrEqual(limits.lockedPortProbeGapMs);
      login = r.at;
    } else {
      const gap = r.at - prev;
      if (gap < limits.minRequestGapMs - 1) early.push(`requests ${gap.toFixed(1)} ms apart`);
    }
    prev = r.at;
    if (r.opcode === OP_ALLOC || r.opcode === OP_LED_SET) continue;
    const before = last.get(r.opcode);
    last.set(r.opcode, r);
    // A write's own reads, and the first read after it dropped the cache, are not polling.
    if (!before || before.writing || r.writing) continue;
    if (disturbed.some((d) => d > before.at - 60 && d <= r.at)) continue;
    const window = fast.has(r.opcode) ? limits.fastPollMs : ttl(r.opcode);
    const gap = r.at - before.at;
    if (gap < window - 2) early.push(`0x${r.opcode.toString(16)} again after ${gap.toFixed(1)} ms`);
  }
  expect(early.length, early.join(", ")).toBeLessThanOrEqual(Math.ceil(seen.length / 100));
}

describe("soak on the fault-injecting fake Deco", () => {
  it(`${HOURS} simulated hour(s), seed ${SEED}`, { timeout: 60_000 + HOURS * 60_000 }, async () => {
    const random = rng(SEED);
    const pick = <T>(list: readonly T[]) => list[Math.floor(random() * list.length)]!;
    // One poll per 30 simulated seconds; the first 40 are calm, to measure the plain rate.
    const polls = Math.max(60, Math.round(HOURS * 120));
    const calm = 40;
    const started = performance.now();
    for (let i = 0; i < calm; i++) {
      const poll = performance.now();
      for (const [path] of SCREENS) expect(await view(path)).not.toBeNull();
      await sleep(30 - (performance.now() - poll));
    }
    const elapsed = performance.now() - started;
    // One login, plus one for each pause long enough to release the idle session (a busy machine).
    const pauses = seen.filter(
      (r, i) => i > 0 && r.at - seen[i - 1]!.at >= limits.sessionIdleReleaseMs - 10,
    ).length;
    expect(fake.stats.authAttempts).toBeGreaterThanOrEqual(1);
    expect(fake.stats.authAttempts).toBeLessThanOrEqual(1 + pauses);
    for (const name of ["CLIENT_LIST_GET", "INTERNET_GET"]) {
      expect(count(getEntry(name)!.opcode)).toBeLessThanOrEqual(
        Math.floor(elapsed / limits.fastPollMs) + 1,
      );
    }
    expect(count(OP_LED_GET)).toBeLessThanOrEqual(Math.floor(elapsed / limits.slowPollMs) + 1);

    const faults: Record<string, () => void | Promise<void>> = {
      dropBeforeReply: () => fake.set({ dropNextRequest: "unhandled" }),
      dropAfterReply: () => fake.set({ dropNextRequest: "handled" }),
      dropOnWrite: () => void (onWrite = pick(["handled", "unhandled"])),
      lockoutAfterWrite: () => fake.set({ lockoutMs: 60, lockoutCloseAfterMs: 10 }),
      slow: () => fake.set({ replyDelayMs: 20 }),
      tooSlow: () => fake.set({ replyDelayMs: 300 }),
      brokenStream: () => fake.set({ corruptNextReply: "stream" }),
      junkPacket: () => fake.set({ corruptNextReply: "packet" }),
      oddPushes: () => fake.set({ unsolicitedPushes: true }),
      appTakesSession: () => fake.appTakesSession(80),
      releaseForApp: async () => {
        expect((await stack.api("/api/session/release", { method: "POST" })).status).toBe(200);
      },
      reboot: () => fake.shutPort(100),
      writeIgnored: () => fake.set({ writesStick: false }),
    };

    for (let i = calm; i < polls; i++) {
      const poll = performance.now();
      // Faults last one poll; the lockout one stays until a write uses it.
      const fault = random() < 0.2 ? pick(Object.keys(faults)) : undefined;
      if (fault) {
        tally.faults++;
        disturb();
        await faults[fault]!();
      }
      await view(pick(SCREENS)[0]);
      await view("/api/overview");
      await status();
      if (random() < 0.2) await writeLed(random() < 0.2 ? 2 : 1);
      if (fault) {
        fake.set({ replyDelayMs: 0, unsolicitedPushes: false, writesStick: true });
        disturb();
      }
      if (random() < 0.02) {
        disturb();
        tally.rejections++;
        const failures = fake.stats.authFailures;
        fake.set({ rejectLogins: true });
        fake.dropConnections();
        const until = Date.now() + 5_000;
        while (!locked()) {
          await view("/api/overview");
          expect(Date.now(), "the next login never came").toBeLessThan(until);
          await sleep(20);
        }
        fake.set({ rejectLogins: false });
        await whileLockedThenUnlock();
        expect(fake.stats.authFailures - failures, "attempts per rejection").toBe(1);
      } else if (locked()) {
        // A link cut after the password went out locks too.
        await whileLockedThenUnlock();
      }
      await clearStop();
      if (i % 60 === 50) {
        tally.outages++;
        fake.set({ dropNextRequest: undefined, corruptNextReply: undefined, lockoutMs: 0 });
        onWrite = undefined;
        await outage();
      }
      await sleep(30 - (performance.now() - poll));
    }

    // Faults over: the panel comes back by itself and nothing is left hanging.
    fake.set({ ...DEFAULT_BEHAVIOR, onRequest: fake.behavior.onRequest });
    onWrite = undefined;
    if (locked()) await whileLockedThenUnlock();
    await clearStop();
    await stack.gate.settled();
    await recovered();
    expect((await status()).state).toBe("connected");
    for (const row of writeJobsRepo.listAfter(t.db, 0)) expect(TERMINAL).toContain(row.state);
    expect(writeJobsRepo.listRollbackPending(t.db)).toEqual([]);
    checkSends();
    checkRate();
    expect(tally.jobs).toBeGreaterThan(0);
    console.info(
      `soak: ${polls} polls, ${JSON.stringify(tally)}, ${seen.length} requests to the fake, ` +
        `${fake.stats.authAttempts} logins tried, ${Math.round(performance.now() - started)} ms`,
    );
  });
});

// The same faults one at a time, so each recovery path is checked on every run.
describe("session recovery paths", { timeout: 30_000 }, () => {
  // No request rate is checked here, so data stays fresh for long enough that a busy machine
  // can load a whole screen within it. The outer afterEach restores this.
  beforeEach(() => void overrideLimits({ fastPollMs: limits.slowPollMs }));

  async function saveLed() {
    const res = await stack.api("/api/led/save", { method: "POST", body: { mode: "scheduled" } });
    expect(res.status).toBe(202);
    const { jobId } = jobStartedSchema.parse(await res.json());
    await stack.gate.settled();
    return writeJobsRepo.get(t.db, jobId)!;
  }

  // Past the cache window, so the next GET has to reach the Deco.
  const expire = () => sleep(limits.slowPollMs + 20);

  // Polls like an open screen until the session says `state`.
  async function until(state: string) {
    const deadline = Date.now() + 5_000;
    for (;;) {
      await view("/api/overview");
      const now = await status();
      if (now.state === state) return now;
      expect(Date.now(), `${now.state}, not ${state}`).toBeLessThan(deadline);
      await sleep(10);
    }
  }

  it("waits out the Deco app taking the session", async () => {
    await expire();
    await recovered();
    // Long enough to watch: no login while it lasts.
    const restore = overrideLimits({ appHoldsSessionBackoffMinMs: 1_500 });
    try {
      // Long enough for a slow login to meet it, but gone before the back-off above ends.
      fake.appTakesSession(1_400);
      const { retryAt } = await until("app_holds_session");
      const logins = count(OP_ALLOC);
      while (Date.now() < retryAt! - 50) {
        await view("/api/overview");
        await sleep(30);
      }
      expect(count(OP_ALLOC), "polled the app off its session").toBe(logins);
      await recovered();
      expect(count(OP_ALLOC)).toBe(logins + 1);
    } finally {
      restore();
    }
  });

  it("logs in once after a rejection, then waits for the user", async () => {
    await recovered();
    fake.set({ rejectLogins: true });
    fake.dropConnections();
    await until("login_locked");
    expect(fake.stats.authFailures).toBe(1);
    fake.set({ rejectLogins: false });
    await whileLockedThenUnlock();
    expect(fake.stats.authFailures).toBe(1);
    await recovered();
  });

  it("stops at a changed host key, without a login, until the user accepts it", async () => {
    await recovered();
    const logins = fake.stats.authAttempts;
    fake.set({ hostKeySet: "b" });
    fake.dropConnections();
    const session = await until("host_key_changed");
    expect(fake.stats.authAttempts).toBe(logins);
    await sleep(20);
    const res = await stack.api("/api/session/accept-host-key", {
      method: "POST",
      body: { fingerprint: session.seenFingerprint },
    });
    expect(res.status).toBe(200);
    await recovered();
  });

  it.each([
    ["a lockout after the write", () => fake.set({ lockoutMs: 80, lockoutCloseAfterMs: 10 })],
    ["the link cut after the Deco took the write", () => void (onWrite = "handled")],
  ])("finishes a write through %s, sending it once", async (_, arm) => {
    await recovered();
    arm();
    expect((await saveLed()).state).toBe("done");
    expect(count(OP_LED_SET)).toBe(1);
    await recovered("/api/led");
  });

  it("reports a write lost with the link as not applied, and does not resend it", async () => {
    await recovered();
    onWrite = "unhandled";
    const job = await saveLed();
    expect(job.state).toBe("failed");
    expect(count(OP_LED_SET)).toBe(1);
    expect(stack.gate.writesStopped()).not.toBeNull();
    await expire();
    await recovered("/api/led");
  });

  it.each([
    ["a broken byte stream", () => fake.set({ corruptNextReply: "stream" })],
    ["a junk reply", () => fake.set({ corruptNextReply: "packet" })],
    ["a reply that never comes in time", () => fake.set({ replyDelayMs: 300 })],
  ])("serves the old data as stale through %s", async (_, arm) => {
    const before = await recovered();
    await expire();
    arm();
    // Still servable however late a busy machine asks for it.
    const restore = overrideLimits({ staleServeMaxMs: 60_000 });
    const during = await view("/api/overview").finally(restore);
    expect(during).toMatchObject({ stale: true });
    expect(during!.readAt).toBeGreaterThanOrEqual(before.readAt);
    fake.set({ replyDelayMs: 0 });
    await expire();
    expect((await recovered()).readAt).toBeGreaterThan(before.readAt);
  });
});
