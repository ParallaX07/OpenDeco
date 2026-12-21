// The NAT/DDNS/routes/LAN writes apply after the Deco answers (UPnP off, job 63, 2026-12-21):
// a read-back that still shows the old value is read again a few times before "not applied".

import { describe, expect, it } from "vite-plus/test";
import { makeTempDb } from "../db/testDb.ts";
import { createGate } from "./jobs.ts";
import { createLockout } from "./lockout.ts";
import { overrideLimits } from "../testing/limits.ts";

type Opts = {
  area?: string;
  write?: string;
  read?: string;
  // the value the n-th read after the write returns (1 = the first read-back); throws on "throw"
  after: (n: number, sent: unknown[]) => Record<string, unknown> | "throw";
  before?: Record<string, unknown>;
  paths?: string[];
  expected?: Record<string, unknown>;
  disruptive?: boolean;
  verifyOnly?: boolean;
};

async function run(o: Opts) {
  const t = makeTempDb();
  const restore = overrideLimits({
    minRequestGapMs: 0,
    lockedPortProbeGapMs: 5,
    postWriteLockoutMs: 200,
    lanReadbackSettleMs: 5,
    lanReadbackTries: 3,
    lanLateApplyWaitMs: 400,
    lanLateWatchGapMs: 10,
  });
  const area = o.area ?? "nat";
  const sent: unknown[] = [];
  let readsAfter = 0;
  const gate = createGate({
    db: t.db,
    port: {
      read: async () => {
        if (sent.length === 0) return o.before ?? { enable: true };
        const v = o.after(++readsAfter, sent);
        if (v === "throw") throw new Error("link closed");
        return v;
      },
      write: async (_name: string, body: unknown) => void sent.push(body),
    } as never,
    mode: "fake",
    session: {
      status: () => ({ readOnly: false, firmware: null, pinnedFingerprint: null }) as never,
      probeReachable: async () => true,
    },
    lockout: createLockout(),
    enabledAreas: [area],
    allowUnverified: true,
  });
  try {
    const paths = o.paths ?? ["enable"];
    const job = await gate.submit({
      area,
      write: o.write ?? "UPNP_SET",
      read: o.read ?? "UPNP_GET",
      body: { operation: "set", params: o.expected ?? { enable: false } },
      paths,
      ...(o.expected && { expected: o.expected }),
      disruptive: o.disruptive,
      restore: () => ({ operation: "set", params: o.before ?? { enable: true } }),
    }).finished;
    await gate.settled?.();
    return { job, readsAfter, sent, stopped: gate.writesStopped() };
  } finally {
    restore();
    t.cleanup();
  }
}

const runWith = (appliesOnRead: number, area = "nat") =>
  run({ area, after: (n) => ({ enable: n < appliesOnRead }) });
describe("late-applying writes", () => {
  it("reads again until the change shows up", async () => {
    const r = await runWith(3);
    expect(r.job.state, r.job.error ?? undefined).toBe("done");
    expect(r.readsAfter).toBe(3);
  });

  it("still fails as not applied, and stops writes, when it never shows up", async () => {
    const r = await runWith(99);
    expect(r.job.state).toBe("failed");
    expect(r.job.error).toMatch(/not applied/);
    expect(r.readsAfter).toBeGreaterThanOrEqual(4); // the first read-back + lanReadbackTries, then the late watch
    // the watch reads no faster than lanLateWatchGapMs and stops at lanLateApplyWaitMs
    expect(r.readsAfter).toBeLessThanOrEqual(4 + Math.ceil(400 / 10) + 1);
    expect(r.stopped).not.toBeNull();
  });

  it("a UPnP flip that lands after the gate gave up stops writes naming the landing", async () => {
    // reads 1-4 (the read-back and lanReadbackTries) still show on; later reads show off
    const r = await run({ after: (n) => ({ enable: n <= 4 }) });
    expect(r.job.state).toBe("failed");
    expect(r.job.error).toMatch(/not applied/);
    expect(r.stopped?.reason).toMatch(/landed after the gate called it not applied/);
    expect(r.stopped?.reason).toMatch(/not applied/);
  });

  it("does not loop when the first read-back already matches", async () => {
    const r = await run({ after: () => ({ enable: false }) });
    expect(r.job.state).toBe("done");
    expect(r.readsAfter).toBe(1);
  });

  it("does not loop when the value moved to something unexpected", async () => {
    const r = await run({
      before: { a: 1, b: 1 },
      paths: ["a", "b"],
      expected: { a: 2, b: 2 },
      disruptive: true,
      after: () => ({ a: 3, b: 1 }),
    });
    expect(r.readsAfter).toBe(1);
    expect(r.job.state).toBe("failed");
  });

  it("a read failure ends the wait, and a bare write is then not applied", async () => {
    const r = await run({ after: (n) => (n === 1 ? { enable: true } : "throw") });
    expect(r.job.state).toBe("failed");
    expect(r.job.error).toMatch(/not applied/);
    expect(r.readsAfter).toBeGreaterThanOrEqual(2); // the watch reads once more, fails, and ends
    expect(r.readsAfter).toBeLessThanOrEqual(4 + Math.ceil(400 / 10) + 1);
    expect(r.stopped).not.toBeNull();
  });

  it("waits through a part-way read-back of a non-disruptive write", async () => {
    const r = await run({
      before: { a: 1, b: 1 },
      paths: ["a", "b"],
      expected: { a: 2, b: 2 },
      after: (n) => (n < 3 ? { a: 2, b: 1 } : { a: 2, b: 2 }),
    });
    expect(r.job.state, r.job.error ?? undefined).toBe("done");
    expect(r.readsAfter).toBe(3);
  });

  it("does not wait on a part-way read-back of a disruptive write", async () => {
    const r = await run({
      before: { a: 1, b: 1 },
      paths: ["a", "b"],
      expected: { a: 2, b: 2 },
      disruptive: true,
      after: (n) => (n < 3 ? { a: 2, b: 1 } : { a: 2, b: 2 }),
    });
    expect(r.readsAfter).toBe(1);
    expect(r.job.state).toBe("failed");
  });

  it("waits for a restore too", async () => {
    // part-way forward write -> the gate restores; the restore shows only on the third read after it
    let restoreReads = 0;
    const r = await run({
      before: { a: 1, b: 1 },
      paths: ["a", "b"],
      expected: { a: 2, b: 2 },
      after: (_n, sent) =>
        sent.length < 2 || ++restoreReads < 3 ? { a: 2, b: 3 } : { a: 1, b: 1 },
    });
    expect(r.job.state, r.job.error ?? undefined).toBe("restored");
    expect(r.sent.length).toBe(2); // the write, then the restore
    expect(restoreReads).toBe(3);
  });

  it("a restore that never lands stops writes", async () => {
    const r = await run({
      before: { a: 1, b: 1 },
      paths: ["a", "b"],
      expected: { a: 2, b: 2 },
      after: () => ({ a: 2, b: 3 }),
    });
    expect(r.job.state).toBe("failed");
    expect(r.job.error).toMatch(/restore did not verify/);
    expect(r.stopped).not.toBeNull();
  });
});
