// Apply-with-rollback through the gate, with a stateful scripted port and a
// temp SQLite. LED stands in for a watched write (the flag is set on its
// registry entry for these tests only; no real opcode is watched yet).

import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";
import type { ConnectivityResult } from "../../shared/schemas/connectivity.ts";
import { makeTempDb } from "../db/testDb.ts";
import { loadFixtures } from "../deco/fake/fixtures.ts";
import type { RouterPort, WriteBody } from "../deco/port.ts";
import { getEntry } from "../deco/registry.ts";
import { auditRepo } from "../repos/auditRepo.ts";
import { scanGuard } from "./optimizationStore.ts";
import { writeJobsRepo } from "../repos/writeJobsRepo.ts";
import { overrideLimits } from "../testing/limits.ts";
import { GateRefusedError } from "./policy.ts";
import { runConnectivityCheck } from "../features/connectivity/connectivity.ts";
import { createGate, type WriteSpec } from "./jobs.ts";
import { createLockout } from "./lockout.ts";

const FIXTURE = loadFixtures().reads.get(0x401a) as Record<string, unknown>;
const OK: ConnectivityResult = { checkedAt: 1, ok: true, steps: [] };
const BAD: ConnectivityResult = { ...OK, ok: false };

let t: ReturnType<typeof makeTempDb>;
let restoreLimits: () => void;
beforeEach(() => {
  t = makeTempDb();
  (getEntry("AUTO_LED_SET") as { rollback?: boolean }).rollback = true;
  restoreLimits = overrideLimits({
    rollbackConfirmMs: 250,
    rollbackCheckRetryMs: 10,
    rollbackCheckSettleMs: 30,
    rollbackBootGraceMs: 60_000,
    lockedPortProbeGapMs: 5,
    lockNeverClosedCutoffMs: 20,
    postWriteLockoutMs: 200,
    wifiReadbackSettleMs: 0,
  });
});
afterEach(() => {
  delete (getEntry("AUTO_LED_SET") as { rollback?: boolean }).rollback;
  restoreLimits();
  t.cleanup();
});

const until = async (fn: () => boolean, ms = 2_000) => {
  const end = Date.now() + ms;
  while (!fn()) {
    if (Date.now() > end) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 5));
  }
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function setup(
  opts: {
    check?: (o?: { freshLogin?: boolean }) => Promise<ConnectivityResult>;
    stickAfter?: number;
    // The read after the first write reports a value no write set.
    mangleAfterFirst?: boolean;
    lineLoad?: { active(): boolean };
    now?: () => number;
  } = {},
) {
  const state = { led: { ...FIXTURE, enable: true } as Record<string, unknown> };
  const sent: WriteBody[] = [];
  const link = { dead: false };
  const port: RouterPort = {
    read: async () => {
      if (link.dead) throw new Error("no answer");
      return opts.mangleAfterFirst && sent.length === 1
        ? { ...state.led, enable: "both" }
        : { ...state.led };
    },
    write: async (_n, body) => {
      sent.push(body);
      if (opts.stickAfter === undefined || sent.length <= opts.stickAfter) {
        state.led = { ...(body.params as Record<string, unknown>) };
      }
    },
  };
  const status = {
    readOnly: false,
    readOnlyReason: null,
    firmware: "fw",
    pinnedFingerprint: "fp",
    state: "connected",
  };
  const make = (areas: string[] = ["led"], now = opts.now) =>
    createGate({
      now,
      db: t.db,
      mode: "fake",
      port,
      session: { status: () => status as never, probeReachable: async () => true },
      lockout: createLockout(),
      enabledAreas: areas,
      allowUnverified: true,
      connectivityCheck: opts.check,
      lineLoad: opts.lineLoad,
    });
  return { state, sent, link, make, status, gate: make() };
}

const spec = (): WriteSpec => ({
  area: "led",
  write: "AUTO_LED_SET",
  read: "AUTO_LED_GET",
  body: { operation: "set", params: { ...FIXTURE, enable: false } },
  paths: ["enable"],
  restore: (snap) => ({ operation: "set", params: snap as Record<string, unknown> }),
});
const row = (id: number) => writeJobsRepo.get(t.db, id)!;

describe("automatic rollback", () => {
  it("a done watched write is pending with a persisted deadline and blocks other writes", async () => {
    const s = setup({ check: async () => OK });
    const before = Date.now();
    const { jobId, finished } = s.gate.submit(spec());
    expect((await finished).state).toBe("done");
    // pending in the same update that marks it done; the countdown starts once
    // the lockout has cleared
    expect(row(jobId).rollbackState).toBe("pending");
    expect(row(jobId).state).toBe("done");
    await until(() => row(jobId).rollbackDeadline !== null);
    expect(row(jobId).rollbackDeadline).toBeGreaterThanOrEqual(before + 250);
    await until(() => row(jobId).rollbackCheckJson !== null);
    expect(() => s.gate.submit(spec())).toThrowError(/waiting for Keep Changes/);
    await s.gate.keepChanges(jobId);
  });

  it("restores when nobody answers by the deadline", async () => {
    const s = setup({ check: async () => OK });
    const { jobId, finished } = s.gate.submit(spec());
    await finished;
    expect(s.state.led.enable).toBe(false);
    await until(() => row(jobId).rollbackState === "reverted");
    const restoreId = row(jobId).rollbackJobId!;
    await until(() => row(restoreId).state === "done");
    expect(row(jobId).rollbackReason).toBe("timeout");
    expect(s.state.led.enable).toBe(true);
    expect(s.sent).toHaveLength(2);
    expect(row(restoreId)).toMatchObject({ rollbackOf: jobId, name: "AUTO_LED_SET" });
    // its own audit row
    expect(auditRepo.list(t.db, { limit: 20 }).some((a) => a.jobId === restoreId)).toBe(true);
    expect(s.gate.writesStopped()).toBeUndefined();
  });

  it("restores at once on a failed connectivity check", async () => {
    const s = setup({ check: async () => BAD });
    const { jobId, finished } = s.gate.submit(spec());
    await finished;
    await until(() => row(jobId).rollbackState === "reverted");
    expect(row(jobId).rollbackReason).toBe("check_failed");
    expect(Date.now()).toBeLessThan(Number(row(jobId).rollbackDeadline));
    await until(() => s.state.led.enable === true);
  });

  it("does nothing after Keep Changes, even past the deadline", async () => {
    const s = setup({ check: async () => OK });
    const { jobId, finished } = s.gate.submit(spec());
    await finished;
    await until(() => row(jobId).rollbackCheckJson !== null);
    expect((await s.gate.keepChanges(jobId))?.rollbackState).toBe("kept");
    await sleep(350);
    expect(s.sent).toHaveLength(1);
    expect(s.state.led.enable).toBe(false);
    expect(await s.gate.keepChanges(jobId)).toBeUndefined();
    expect(await s.gate.revertChanges(jobId)).toBeUndefined();
  });

  it("Revert sends the restore at once", async () => {
    const s = setup({ check: async () => OK });
    const { jobId, finished } = s.gate.submit(spec());
    await finished;
    const r = await s.gate.revertChanges(jobId);
    expect(r).toMatchObject({ rollbackState: "reverted", rollbackReason: "user" });
    await until(() => s.state.led.enable === true);
  });

  it("a Revert goes out while a speed test runs, and busy() holds until its check has finished", async () => {
    let loaded = false;
    let release: () => void = () => {};
    const hold = new Promise<void>((r) => (release = r));
    let calls = 0;
    // The first checks (the watch) pass at once; the post-revert check waits for `release`.
    const s = setup({
      lineLoad: { active: () => loaded },
      check: async () => {
        if (calls++ >= 1 && reverted) await hold;
        return OK;
      },
    });
    let reverted = false;
    const { jobId, finished } = s.gate.submit(spec());
    await finished;
    // A speed test starts now (the gate would have refused it while this watch was open; the
    // flag is raised directly to test the gate's side).
    loaded = true;
    expect(() => s.gate.submit(spec())).toThrow(GateRefusedError);
    reverted = true;
    const r = await s.gate.revertChanges(jobId);
    expect(r).toMatchObject({ rollbackState: "reverted", rollbackReason: "user" });
    await until(() => s.state.led.enable === true); // the internal restore was sent
    expect(s.sent).toHaveLength(2);
    // Job rows are final but the post-revert connectivity check is still running.
    const restoreId = row(jobId).rollbackJobId!;
    await until(() => row(restoreId).state === "done");
    expect(writeJobsRepo.anyActive(t.db)).toBe(false);
    expect(s.gate.busy()).not.toBeNull();
    release();
    await s.gate.settled();
    await until(() => s.gate.busy() === null);
  });

  it("a Revert goes out while a Wi-Fi scan is in flight; a new write does not", async () => {
    const s = setup({ check: async () => OK });
    const { jobId, finished } = s.gate.submit(spec());
    await finished;
    scanGuard.begin(t.db);
    const r = await s.gate.revertChanges(jobId);
    expect(r).toMatchObject({ rollbackState: "reverted" });
    await until(() => s.state.led.enable === true);
    await s.gate.settled();
    expect(() => s.gate.submit(spec())).toThrowError(/scan is running/);
    scanGuard.end(t.db);
  });

  it("a restore that does not verify stops writes", async () => {
    const s = setup({ check: async () => BAD, stickAfter: 1 });
    const { jobId, finished } = s.gate.submit(spec());
    await finished;
    await until(() => row(jobId).rollbackJobId !== null);
    const restoreId = row(jobId).rollbackJobId!;
    await until(() => row(restoreId).state === "failed");
    expect(s.gate.writesStopped()).toMatchObject({ jobId: restoreId });
  });

  it("after a restart: an expired pending rollback is restored, a stale one is dropped", async () => {
    const s = setup({ check: async () => OK });
    const { jobId, finished } = s.gate.submit(spec());
    await finished;
    // The "restart": a new gate on the same database, the deadline long past.
    writeJobsRepo.update(t.db, jobId, { rollbackDeadline: Date.now() - 1_000 }, Date.now());
    const g2 = s.make();
    await g2.resume();
    expect(row(jobId)).toMatchObject({ rollbackState: "reverted", rollbackReason: "boot" });
    await until(() => s.state.led.enable === true);

    // A stale one (older than the grace) sends nothing.
    s.state.led = { ...FIXTURE, enable: false };
    const sentBefore = s.sent.length;
    const stale = writeJobsRepo.create(t.db, {
      area: "led",
      name: "AUTO_LED_SET",
      opcode: 0x401b,
      disruptive: false,
      requestJson: "{}",
      mode: "fake",
      createdAt: 1,
      updatedAt: 1,
    });
    writeJobsRepo.update(
      t.db,
      stale,
      { state: "done", rollbackState: "pending", rollbackDeadline: Date.now() - 3_600_000 },
      1,
    );
    await s.make().resume();
    expect(row(stale)).toMatchObject({ rollbackState: "expired", rollbackReason: "stale" });
    expect(s.sent).toHaveLength(sentBefore);
    expect(s.gate.writesStopped()).toMatchObject({
      jobId: stale,
      reason: `a change was left unconfirmed while the panel was off: job ${stale} AUTO_LED_SET; check it in the Deco app, then clear the stop`,
    });
  });

  describe("a job resumed long after it was sent", () => {
    // A done watched write, its row put back to where a crash would have left it.
    const crashed = async (patch: Parameters<typeof writeJobsRepo.update>[2]) => {
      const s = setup({ check: async () => OK });
      const { jobId, finished } = s.gate.submit(spec());
      await finished;
      await s.gate.settled();
      writeJobsRepo.update(t.db, jobId, { rollbackDeadline: null, ...patch }, Date.now());
      return { s, jobId };
    };
    const later = (ms: number) => () => Date.now() + ms;
    const OLD = 3 * 24 * 3_600_000;
    const sending = { state: "sending" as const, rollbackState: null };
    const expectStopped = (s: ReturnType<typeof setup>, jobId: number) => {
      expect(s.sent).toHaveLength(1); // the forward write only
      expect(s.gate.writesStopped()).toMatchObject({ jobId });
      expect(s.gate.writesStopped()!.reason).toContain(`job ${jobId} AUTO_LED_SET`);
    };

    it("sending, verifies: no watch, nothing sent, stopped", async () => {
      const { s, jobId } = await crashed(sending);
      const g2 = s.make(["led"], later(OLD));
      await g2.resume();
      await g2.settled();
      expect(row(jobId)).toMatchObject({ state: "done", rollbackState: "expired" });
      expectStopped(s, jobId);
    });

    it("sending, fresh: watched as before", async () => {
      const { s, jobId } = await crashed(sending);
      await s.make(["led"], later(1_000)).resume();
      expect(row(jobId)).toMatchObject({ state: "done", rollbackState: "pending" });
      expect(s.gate.writesStopped()).toBeUndefined();
      await until(() => row(jobId).rollbackState === "reverted");
    });

    it("sending, never read back: nothing sent back", async () => {
      const { s, jobId } = await crashed(sending);
      s.link.dead = true;
      const g2 = s.make(["led"], later(OLD));
      await g2.resume();
      await g2.settled();
      expect(row(jobId).state).toBe("failed");
      expectStopped(s, jobId);
    });

    it("left between its requests: nothing sent back", async () => {
      const { s, jobId } = await crashed(sending);
      t.db.$client
        .prepare("UPDATE write_jobs SET lead_json = '[' || request_json || ']' WHERE id = ?")
        .run(jobId);
      const g2 = s.make(["led"], later(OLD));
      await g2.resume();
      await g2.settled();
      expect(row(jobId).state).toBe("failed");
      expectStopped(s, jobId);
    });

    it("pending with no deadline: expired, stopped", async () => {
      const { s, jobId } = await crashed({ rollbackState: "pending" });
      await s.make(["led"], later(OLD)).resume();
      expect(row(jobId)).toMatchObject({ rollbackState: "expired", rollbackDeadline: null });
      expectStopped(s, jobId);
    });

    it("pending with no deadline, fresh: the countdown starts", async () => {
      const { s, jobId } = await crashed({ rollbackState: "pending" });
      await s.make(["led"], later(1_000)).resume();
      expect(row(jobId).rollbackDeadline).not.toBeNull();
      expect(s.gate.writesStopped()).toBeUndefined();
      await until(() => row(jobId).rollbackState === "reverted");
    });
  });

  it("a restart before the deadline re-arms the timer", async () => {
    const s = setup({ check: async () => OK });
    const { jobId, finished } = s.gate.submit(spec());
    await finished;
    const g2 = s.make();
    await g2.resume();
    await until(() => row(jobId).rollbackState === "reverted");
  });

  it("a check that fails only because the Deco could not be read does not revert", async () => {
    const s = setup({
      check: () =>
        runConnectivityCheck({
          readInternet: async () => {
            throw new Error("the Deco is locked after the write");
          },
          probe: { ping: async () => "reply", resolve: async () => true },
        }),
    });
    const { jobId, finished } = s.gate.submit(spec());
    await finished;
    await until(() => row(jobId).rollbackCheckJson !== null);
    await sleep(120); // well past the settle window and several retries
    expect(row(jobId).rollbackState).toBe("pending");
    expect(s.sent).toHaveLength(1);
    // Keep is refused while the check cannot read the Deco: Revert or wait.
    await expect(s.gate.keepChanges(jobId)).rejects.toThrow(/could not reach the Deco/);
    await s.gate.revertChanges(jobId);
  });

  it("refuses Keep Changes until a check has passed", async () => {
    const s = setup({ check: () => sleep(30).then(() => OK) });
    const { jobId, finished } = s.gate.submit(spec());
    await finished;
    await expect(s.gate.keepChanges(jobId)).rejects.toThrow(GateRefusedError);
    await expect(s.gate.keepChanges(jobId)).rejects.toThrow(/has not run yet/);
    await until(() => row(jobId).rollbackCheckJson !== null);
    expect((await s.gate.keepChanges(jobId))?.rollbackState).toBe("kept");
  });

  describe("the check after a revert that cannot read the Deco gets one fresh login", () => {
    const UNKNOWN: ConnectivityResult = {
      checkedAt: 1,
      ok: true,
      steps: [{ id: "deco", status: "unknown", detail: "not read" } as never],
    };
    const mk = (fresh: ConnectivityResult) => {
      const calls: string[] = [];
      const s = setup({
        check: async (o) => {
          calls.push(o?.freshLogin ? "fresh" : "plain");
          if (o?.freshLogin) return fresh;
          return s.sent.length < 2 ? BAD : UNKNOWN; // down until the revert, then unreadable
        },
      });
      return { s, calls };
    };

    it("a passing fresh check counts as back: no stop", async () => {
      const { s, calls } = mk(OK);
      const { jobId, finished } = s.gate.submit(spec());
      await finished;
      await until(
        () => row(row(jobId).rollbackJobId ?? jobId).state === "done" && s.sent.length === 2,
      );
      await s.gate.settled();
      expect(calls.filter((c) => c === "fresh")).toHaveLength(1);
      expect(s.gate.writesStopped()).toBeUndefined();
    });

    it("a fresh check that still cannot read stops writes, and is not tried again", async () => {
      const { s, calls } = mk(UNKNOWN);
      const { jobId, finished } = s.gate.submit(spec());
      await finished;
      await until(() => s.sent.length === 2);
      await s.gate.settled();
      expect(calls.filter((c) => c === "fresh")).toHaveLength(1);
      expect(s.gate.writesStopped()!.reason).toMatch(
        new RegExp(`not back after the revert of job ${jobId} \\(it could not be checked\\)`),
      );
    });
  });

  it("a job queued behind a write that failed its read-back is never sent: the undo goes first", async () => {
    const s = setup({ check: async () => OK, mangleAfterFirst: true });
    const first = s.gate.submit({ ...spec(), disruptive: true });
    const second = s.gate.submit(spec());
    expect((await first.finished).state).toBe("failed");
    expect((await second.finished).state).toBe("failed");
    await s.gate.settled();
    expect(row(second.jobId).error).toMatch(/being undone; nothing sent/);
    expect(row(first.jobId)).toMatchObject({ rollbackReason: "verify_failed" });
    // the first write, then its undo (the snapshot): the second body never went out
    expect(s.sent).toHaveLength(2);
    expect(s.state.led.enable).toBe(true);
    expect(s.gate.writesStopped()!.reason).toMatch(new RegExp(`job ${first.jobId} did not verify`));
  });

  it("drain() refuses every new write after an interrupt, nothing sent", async () => {
    const s = setup({ check: async () => OK });
    s.gate.drain();
    expect(() => s.gate.submit(spec())).toThrow(GateRefusedError);
    expect(() => s.gate.submit(spec())).toThrow(/interrupted/);
    expect(s.sent).toHaveLength(0);
  });

  it("a revert that cannot be queued ends revert_failed and stops writes", async () => {
    const s = setup({ check: async () => OK });
    const { jobId, finished } = s.gate.submit(spec());
    await finished;
    writeJobsRepo.update(t.db, jobId, { rollbackDeadline: Date.now() - 1_000 }, Date.now());
    // The row's area is not the write's own: the undo is refused, also with that area off.
    t.db.$client.prepare("UPDATE write_jobs SET area = 'wifi' WHERE id = ?").run(jobId);
    await s.make([]).resume();
    expect(row(jobId).rollbackState).toBe("revert_failed");
    expect(s.gate.writesStopped()).toMatchObject({ jobId });
    expect(s.sent).toHaveLength(1);
  });

  it("a boot revert sends nothing when the firmware or host key differs after login", async () => {
    for (const change of [{ firmware: "other" }, { pinnedFingerprint: "other" }]) {
      const s = setup({ check: async () => OK });
      const { jobId, finished } = s.gate.submit(spec());
      await finished;
      await s.gate.settled();
      writeJobsRepo.update(t.db, jobId, { rollbackDeadline: Date.now() - 1_000 }, Date.now());
      Object.assign(s.status, change);
      await s.make().resume();
      const restoreId = row(jobId).rollbackJobId!;
      await until(() => row(restoreId).state === "failed");
      expect(row(restoreId).error).toMatch(/host key or firmware differs/);
      expect(s.sent).toHaveLength(1);
      expect(s.gate.writesStopped()).toBeDefined();
      s.gate.clearWritesStopped();
      await s.gate.keepChanges(jobId);
      t.db.$client.exec("DELETE FROM audit_log; DELETE FROM write_jobs; DELETE FROM snapshots;");
    }
  });

  it("the undo is refused when another field of the restore body changed since", async () => {
    const s = setup({ check: async () => BAD });
    const { jobId, finished } = s.gate.submit(spec()); // full-snapshot restore body
    await finished;
    s.state.led.time_end = 600; // changed in the app meanwhile
    await until(() => row(jobId).rollbackJobId !== null);
    const restoreId = row(jobId).rollbackJobId!;
    await until(() => row(restoreId).state === "failed");
    expect(row(restoreId).error).toMatch(/no longer holds/);
    expect(s.sent).toHaveLength(1);
  });

  it("a partial restore body only guards the fields it names", async () => {
    const s = setup({ check: async () => BAD });
    const partial = {
      ...spec(),
      restore: () => ({ operation: "set", params: { enable: true } }),
    };
    const { jobId, finished } = s.gate.submit(partial);
    await finished;
    s.state.led.time_end = 600; // not in the restore body: left alone
    await until(() => row(jobId).rollbackJobId !== null);
    await until(() => s.sent.length === 2);
    expect(s.sent[1]!.params).toEqual({ enable: true });
  });
});
