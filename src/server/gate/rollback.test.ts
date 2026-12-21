// The watch window a job gets: IPV6_SET has its own longer windows, every other watched
// write (and an IPV6_SET that sends its own PPPoE login) the generic ones. With a fake
// clock: when a failing check reverts, and that Keep needs a fresh pass.

import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import {
  IPV6_ROLLBACK_CONFIRM_MS,
  IPV6_ROLLBACK_SETTLE_MS,
  ROLLBACK_CONFIRM_MS,
  ROLLBACK_SETTLE_MS,
} from "../../shared/cadence.ts";
import type { ConnectivityResult } from "../../shared/schemas/connectivity.ts";
import { makeTempDb } from "../db/testDb.ts";
import { writeJobsRepo } from "../repos/writeJobsRepo.ts";
import { overrideLimits } from "../testing/limits.ts";
import { limits } from "../limits.ts";
import { createRollback, jobWindows, rollbackWindows, type RollbackReason } from "./rollback.ts";

let t: ReturnType<typeof makeTempDb>;
let restoreLimits: () => void;
beforeEach(() => {
  t = makeTempDb();
  restoreLimits = overrideLimits({
    rollbackConfirmMs: 90_000,
    ipv6RollbackConfirmMs: 180_000,
    rollbackCheckSettleMs: 30_000,
    ipv6RollbackCheckSettleMs: 120_000,
    rollbackCheckRetryMs: 5_000,
  });
});
afterEach(() => {
  restoreLimits();
  t.cleanup();
});

const pendingJob = (name: string, opcode: number, requestJson = "{}") => {
  const id = writeJobsRepo.create(t.db, {
    area: name === "IPV6_SET" ? "ipv6" : "ipv4",
    name,
    opcode,
    disruptive: true,
    mode: "fake",
    requestJson,
    createdAt: 0,
    updatedAt: 0,
  });
  writeJobsRepo.update(t.db, id, { state: "done", rollbackState: "pending" }, 0);
  return id;
};

describe("rollback windows", () => {
  it("an IPV6_SET job's deadline uses the IPv6 window, an IPV4_SET job's the generic one", () => {
    const at = 1_000_000;
    const rollback = createRollback({
      db: t.db,
      now: () => at,
      mine: () => true,
      revert: async () => undefined,
      onRevertFailed: () => undefined,
    });
    const v6 = pendingJob("IPV6_SET", 0x4007);
    const v4 = pendingJob("IPV4_SET", 0x4003);
    rollback.begin(v6);
    rollback.begin(v4);
    expect(writeJobsRepo.get(t.db, v6)!.rollbackDeadline).toBe(at + 180_000);
    expect(writeJobsRepo.get(t.db, v4)!.rollbackDeadline).toBe(at + 90_000);
    expect(rollbackWindows("IPV6_SET")).toEqual({ confirmMs: 180_000, settleMs: 120_000 });
    expect(rollbackWindows("IPV4_SET")).toEqual({ confirmMs: 90_000, settleMs: 30_000 });
    // the timers are unref'd; keep them from firing after the test
    void rollback.keep(v6);
    void rollback.keep(v4);
  });
});

const OWN_LOGIN = JSON.stringify({
  operation: "write",
  params: { enable_ipv6: true, wan: { dial_type: "pppoev6", user_info: { username: "dXNlcg==" } } },
});

describe("an IPV6_SET that sends its own PPPoE login", () => {
  it("gets the generic windows, not the longer IPv6 ones", () => {
    const own = writeJobsRepo.get(t.db, pendingJob("IPV6_SET", 0x4007, OWN_LOGIN))!;
    const plain = writeJobsRepo.get(t.db, pendingJob("IPV6_SET", 0x4007))!;
    expect(jobWindows(own)).toEqual({ confirmMs: 90_000, settleMs: 30_000 });
    expect(jobWindows(plain)).toEqual({ confirmMs: 180_000, settleMs: 120_000 });
    // a login sent only in request 1 of a two-request job counts too
    const lead = { ...own, requestJson: "{}", leadJson: JSON.stringify([JSON.parse(OWN_LOGIN)]) };
    expect(jobWindows(lead)).toEqual({ confirmMs: 90_000, settleMs: 30_000 });
  });
});

const result = (ok: boolean): ConnectivityResult => ({
  checkedAt: 0,
  ok,
  steps: [{ step: "dns", status: ok ? "pass" : "fail", detail: "" }],
});

describe("with a fake clock", () => {
  beforeEach(() => vi.useFakeTimers({ now: 1_000_000 }));
  afterEach(() => vi.useRealTimers());

  const watch = (lineUp: () => boolean) => {
    const reverts: { id: number; reason: RollbackReason; at: number }[] = [];
    const rollback = createRollback({
      db: t.db,
      now: () => Date.now(),
      check: async () => result(lineUp()),
      mine: () => true,
      revert: async (job, reason) => void reverts.push({ id: job.id, reason, at: Date.now() }),
      onRevertFailed: () => undefined,
    });
    return { rollback, reverts };
  };

  it.each([
    ["IPV6_SET", 0x4007, 120_000],
    ["IPV4_SET", 0x4003, 30_000],
  ])("a failing %s check reverts at %i ms and not before", async (name, opcode, settle) => {
    const { rollback, reverts } = watch(() => false);
    const id = pendingJob(name, opcode);
    const t0 = Date.now();
    rollback.begin(id);
    await vi.advanceTimersByTimeAsync(settle - 1);
    expect(reverts).toEqual([]);
    expect(writeJobsRepo.get(t.db, id)!.rollbackState).toBe("pending");
    await vi.advanceTimersByTimeAsync(limits.rollbackCheckRetryMs);
    expect(reverts).toHaveLength(1);
    expect(reverts[0]!.reason).toBe("check_failed");
    // reverted on the first check at or after the settle window
    expect(reverts[0]!.at - t0).toBeGreaterThanOrEqual(settle);
    expect(reverts[0]!.at - t0).toBeLessThanOrEqual(settle + limits.rollbackCheckRetryMs);
  });

  it("checks go on after a pass: a later failure refuses Keep and reverts after the settle grace", async () => {
    let up = true;
    const { rollback, reverts } = watch(() => up);
    const id = pendingJob("IPV4_SET", 0x4003);
    rollback.begin(id);
    await vi.advanceTimersByTimeAsync(limits.rollbackCheckRetryMs * 2);
    // a pass, then the line drops
    up = false;
    await vi.advanceTimersByTimeAsync(limits.rollbackCheckRetryMs);
    expect(() => rollback.keep(id)).toThrow(/the connectivity check fails/);
    const dropped = Date.now();
    await vi.advanceTimersByTimeAsync(
      limits.rollbackCheckSettleMs - 2 * limits.rollbackCheckRetryMs,
    );
    expect(reverts).toEqual([]);
    await vi.advanceTimersByTimeAsync(3 * limits.rollbackCheckRetryMs);
    expect(reverts.map((r) => r.reason)).toEqual(["check_failed"]);
    expect(reverts[0]!.at - dropped).toBeLessThanOrEqual(limits.rollbackCheckSettleMs);
  });

  it("Keep refuses a pass whose check started rollbackKeepFreshMs ago or more", async () => {
    let calls = 0;
    const rollback = createRollback({
      db: t.db,
      now: () => Date.now(),
      // passes once, then hangs (the next check never answers)
      check: () => (calls++ === 0 ? Promise.resolve(result(true)) : new Promise(() => undefined)),
      mine: () => true,
      revert: async () => undefined,
      onRevertFailed: () => undefined,
    });
    const id = pendingJob("IPV4_SET", 0x4003);
    rollback.begin(id);
    await vi.advanceTimersByTimeAsync(1);
    await vi.advanceTimersByTimeAsync(limits.rollbackKeepFreshMs);
    expect(() => rollback.keep(id)).toThrow(/too old/);
    expect(writeJobsRepo.get(t.db, id)!.rollbackState).toBe("pending");
    void rollback.revert(id);
  });

  it("Keep refuses a slow check's pass when the check started before the bound", async () => {
    // one pass that takes 20 s to answer: its Deco read is as old as its start
    const slow = 20_000;
    let calls = 0;
    const rollback = createRollback({
      db: t.db,
      now: () => Date.now(),
      check: () =>
        calls++ === 0
          ? new Promise<ConnectivityResult>((r) => setTimeout(() => r(result(true)), slow))
          : new Promise(() => undefined),
      mine: () => true,
      revert: async () => undefined,
      onRevertFailed: () => undefined,
    });
    const id = pendingJob("IPV4_SET", 0x4003);
    rollback.begin(id);
    await vi.advanceTimersByTimeAsync(slow);
    const c = JSON.parse(writeJobsRepo.get(t.db, id)!.rollbackCheckJson!);
    expect(c.checkedAt - c.startedAt).toBe(slow);
    // fresh by its end (10 s < 25 s), stale by its start (30 s): refused
    await vi.advanceTimersByTimeAsync(limits.rollbackKeepFreshMs - slow + 5_000);
    expect(Date.now() - c.checkedAt).toBeLessThan(limits.rollbackKeepFreshMs);
    expect(() => rollback.keep(id)).toThrow(/too old/);
    void rollback.revert(id);
  });

  it("Keep is allowed right after a fresh pass", async () => {
    const { rollback } = watch(() => true);
    const id = pendingJob("IPV6_SET", 0x4007);
    rollback.begin(id);
    await vi.advanceTimersByTimeAsync(1);
    expect(rollback.keep(id)!.rollbackState).toBe("kept");
  });
});

describe("a finished watch leaves no timer behind", () => {
  beforeEach(() => vi.useFakeTimers({ now: 1_000_000 }));
  afterEach(() => vi.useRealTimers());

  const make = () => {
    let checks = 0;
    const rollback = createRollback({
      db: t.db,
      now: () => Date.now(),
      check: async () => (checks++, result(true)),
      mine: () => true,
      revert: async () => undefined,
      onRevertFailed: () => undefined,
    });
    return { rollback, checks: () => checks };
  };

  it("Keep stops the check loop: no timer fires once the database is closed", async () => {
    const { rollback, checks } = make();
    const id = pendingJob("IPV4_SET", 0x4003);
    rollback.begin(id);
    await vi.advanceTimersByTimeAsync(1);
    rollback.keep(id);
    expect(vi.getTimerCount()).toBe(0);
    const before = checks();
    t.db.$client.close();
    await vi.advanceTimersByTimeAsync(limits.rollbackCheckRetryMs * 3);
    expect(checks()).toBe(before);
  });

  it("Revert and dispose() stop it too", async () => {
    const { rollback } = make();
    const a = pendingJob("IPV4_SET", 0x4003);
    const b = pendingJob("IPV4_SET", 0x4003);
    rollback.begin(a);
    rollback.begin(b);
    await vi.advanceTimersByTimeAsync(1);
    await rollback.revert(a);
    rollback.dispose();
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("the watch windows stay sane", () => {
  it.each([
    [
      "cadence",
      ROLLBACK_SETTLE_MS,
      ROLLBACK_CONFIRM_MS,
      IPV6_ROLLBACK_SETTLE_MS,
      IPV6_ROLLBACK_CONFIRM_MS,
    ],
  ])(
    "%s: settle < confirm, confirm within the boot grace, IPv6 at most 5 min",
    (_, s, c, s6, c6) => {
      expect(s).toBeLessThan(c);
      expect(s6).toBeLessThan(c6);
      for (const v of [c, c6]) expect(v).toBeLessThanOrEqual(10 * 60_000);
      for (const v of [s6, c6]) expect(v).toBeLessThanOrEqual(5 * 60_000);
    },
  );

  it("limits: the same, and the boot grace covers both confirm windows", () => {
    restoreLimits(); // the real values, not this file's overrides
    restoreLimits = () => undefined;
    expect(limits.rollbackCheckSettleMs).toBeLessThan(limits.rollbackConfirmMs);
    expect(limits.ipv6RollbackCheckSettleMs).toBeLessThan(limits.ipv6RollbackConfirmMs);
    expect(limits.rollbackConfirmMs).toBeLessThanOrEqual(limits.rollbackBootGraceMs);
    expect(limits.ipv6RollbackConfirmMs).toBeLessThanOrEqual(limits.rollbackBootGraceMs);
    expect(limits.ipv6RollbackCheckSettleMs).toBeLessThanOrEqual(5 * 60_000);
    expect(limits.ipv6RollbackConfirmMs).toBeLessThanOrEqual(5 * 60_000);
    // Keep's freshness bound is well inside the settle window
    expect(limits.rollbackKeepFreshMs).toBeLessThan(limits.rollbackCheckSettleMs);
    expect(limits.rollbackKeepFreshMs).toBeGreaterThan(limits.rollbackCheckRetryMs);
  });
});
