// Seeded random restarts of the panel around write jobs, on one SQLite file, against the fake
// Deco. Each round submits a job, kills the panel at a random point of its life (its database
// closes, so the dead gate can change nothing), starts a new one and resumes. Whatever the
// point: every submitted job is still there, ends once, and was sent to the Deco at most once.

import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";
import { closeDb, openDb, type Db } from "../db/client.ts";
import { MIGRATIONS_DIR, makeTempDb } from "../db/testDb.ts";
import { startFakeDeco, type FakeDeco } from "../deco/fake/index.ts";
import { createLivePort, type RouterPort } from "../deco/port.ts";
import { getEntry } from "../deco/registry.ts";
import { DecoSession } from "../deco/session.ts";
import { discover } from "../deco/tdp.ts";
import { writeJobsRepo } from "../repos/writeJobsRepo.ts";
import { overrideLimits } from "../testing/limits.ts";
import { rng } from "../testing/soak.ts";
import { createGate, type WriteSpec } from "./jobs.ts";
import { createLockout } from "./lockout.ts";

const SEED = Number(process.env.SOAK_SEED ?? 20261223);
const OP_LED = 0x401a;
const TERMINAL = ["done", "failed", "restored"];
const POINTS = [
  "none",
  "queued",
  "snapshotting",
  "sending, nothing sent",
  "sending, sent",
  "locked out",
  "verifying",
  "rollback pending",
] as const;
type Point = (typeof POINTS)[number];
// Where each job stands when the panel dies.
const STATES: Record<Point, string[]> = {
  none: ["done"],
  queued: ["snapshotting", "queued"],
  snapshotting: ["snapshotting"],
  "sending, nothing sent": ["sending"],
  "sending, sent": ["sending"],
  "locked out": ["router_busy"],
  // The read-back right after the ACK runs before the row moves on.
  verifying: ["sending", "router_busy", "verifying"],
  "rollback pending": ["done"],
};
const AFTER = ["keep", "revert", "expired just now", "expired long ago"] as const;

let fake: FakeDeco;
let t: ReturnType<typeof makeTempDb>;
let restoreLimits: () => void;

beforeAll(async () => {
  fake = await startFakeDeco();
  t = makeTempDb();
  restoreLimits = overrideLimits({
    minRequestGapMs: 0,
    lockedPortProbeGapMs: 10,
    lockNeverClosedCutoffMs: 30,
    postWriteLockoutMs: 2_000,
    probeConnectTimeoutMs: 300,
    requestTimeoutMs: 1_000,
    tdpTimeoutMs: 500,
    rollbackConfirmMs: 60_000,
    rollbackCheckRetryMs: 10,
    rollbackCheckSettleMs: 20,
    rollbackBootGraceMs: 60_000,
  });
});
afterAll(async () => {
  delete (getEntry("AUTO_LED_SET") as { rollback?: boolean }).rollback;
  restoreLimits();
  t.cleanup();
  await fake.stop();
});

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const hang = () => new Promise<never>(() => {});

// One run of the panel process. `kill()` is the crash.
function boot(wrap: (p: RouterPort) => RouterPort = (p) => p) {
  const db: Db = openDb(t.dir, MIGRATIONS_DIR);
  const session = new DecoSession({
    db,
    config: { host: fake.host, email: fake.email, password: fake.password },
    discover: (host) => discover(host, { port: fake.tdpPort, timeoutMs: 500 }),
  });
  const gate = createGate({
    db,
    mode: "fake",
    port: wrap(createLivePort(session)),
    session,
    lockout: createLockout(),
    enabledAreas: ["led"],
    allowUnverified: true,
    connectivityCheck: async () => ({ checkedAt: 1, ok: true, steps: [] }),
  });
  return {
    db,
    gate,
    async kill() {
      gate.dispose();
      closeDb(db);
      await session.close();
    },
  };
}
type Panel = ReturnType<typeof boot>;

const ledOn = () => (fake.readState(OP_LED) as { enable: boolean }).enable;
const spec = (enable: boolean): WriteSpec => ({
  area: "led",
  write: "AUTO_LED_SET",
  read: "AUTO_LED_GET",
  body: {
    operation: "set",
    params: { ...(fake.readState(OP_LED) as Record<string, unknown>), enable },
  },
  paths: ["enable"],
  restore: (snap) => ({ operation: "set", params: snap as Record<string, unknown> }),
});

// A port that stops answering at `point`, as a process killed there would.
function stallAt(point: Point, reached: () => void) {
  let sent = false;
  const stall = () => {
    reached();
    return hang();
  };
  return (p: RouterPort): RouterPort => ({
    read: async (name, o) => {
      if (!sent && (point === "queued" || point === "snapshotting")) return stall();
      if (sent && point === "verifying") return stall();
      return p.read(name, o);
    },
    write: async (name, body, o) => {
      if (point === "sending, nothing sent") return stall();
      await p.write(name, body, o);
      sent = true;
      if (point === "sending, sent") await stall();
    },
  });
}

async function waitFor(what: string, done: () => boolean) {
  const end = Date.now() + 5_000;
  while (!done()) {
    if (Date.now() > end) throw new Error(`never reached: ${what}`);
    await sleep(2);
  }
}

describe(`job state machine across restarts (seed ${SEED})`, () => {
  const random = rng(SEED);
  const pick = <T>(list: readonly T[]) => list[Math.floor(random() * list.length)]!;
  // Every point once, then at random.
  const rounds = [...POINTS, ...AFTER.map(() => "rollback pending" as const)];
  while (rounds.length < 30) rounds.push(pick(POINTS));
  let expiries = 0;

  it.each(rounds.map((point, i) => [i, point] as const))(
    "round %i: killed at %s",
    { timeout: 30_000 },
    async (_, point) => {
      const watched = point === "rollback pending";
      if (watched) (getEntry("AUTO_LED_SET") as { rollback?: boolean }).rollback = true;
      else delete (getEntry("AUTO_LED_SET") as { rollback?: boolean }).rollback;
      // Each of the four answers to a pending rollback at least once.
      const after = watched ? (AFTER[expiries++] ?? pick(AFTER)) : undefined;
      fake.set({
        lockoutMs: point === "locked out" ? 150 : 0,
        lockoutCloseAfterMs: 0,
      });

      const before = ledOn();
      const writes = fake.stats.writes;
      let reached = false;
      let first: Panel = boot(stallAt(point, () => void (reached = true)));
      const lastId = writeJobsRepo.latestId(first.db) ?? 0;
      const jobs = [first.gate.submit(spec(!before)).jobId];
      if (point === "queued") jobs.push(first.gate.submit(spec(!before)).jobId);
      const row = (panel: Panel, id: number) => writeJobsRepo.get(panel.db, id)!;

      if (point === "none") await first.gate.settled();
      else if (point === "locked out") {
        await waitFor(point, () => row(first, jobs[0]!).state === "router_busy");
      } else if (watched) {
        await waitFor(point, () => row(first, jobs[0]!).rollbackDeadline !== null);
      } else await waitFor(point, () => reached);

      jobs.forEach((id, n) => {
        const expected = point === "queued" ? [STATES.queued[n]] : STATES[point];
        expect(expected).toContain(row(first, id).state);
      });

      if (after?.startsWith("expired")) {
        const ago = after === "expired just now" ? 1_000 : 3_600_000;
        writeJobsRepo.update(
          first.db,
          jobs[0]!,
          { rollbackDeadline: Date.now() - ago },
          Date.now(),
        );
      }
      await first.kill();

      // Sometimes the new panel dies too, while it is still reading back.
      if (random() < 0.3 && point !== "none" && !watched) {
        let again = false;
        const second = boot((p) => ({
          read: () => {
            again = true;
            return hang();
          },
          write: (name, body, o) => p.write(name, body, o),
        }));
        const resumed = second.gate.resume();
        await Promise.race([resumed, waitFor("second crash", () => again).catch(() => {})]);
        await second.kill();
      }

      first = boot();
      await first.gate.resume();
      await first.gate.settled();
      if (after === "keep") await first.gate.keepChanges(jobs[0]!);
      if (after === "revert") await first.gate.revertChanges(jobs[0]!);
      await first.gate.settled();

      const made = writeJobsRepo.listAfter(first.db, lastId);
      for (const id of jobs) expect(made.map((r) => r.id)).toContain(id);
      for (const r of made) expect(TERMINAL, `job ${r.id}: ${r.state}`).toContain(r.state);
      expect(writeJobsRepo.listRollbackPending(first.db)).toEqual([]);

      const sends = fake.stats.writes - writes;
      const state = jobs.map((id) => row(first, id).state);
      const reverted = after === "revert" || after === "expired just now";
      if (point === "queued" || point === "snapshotting" || point === "sending, nothing sent") {
        expect(state).toEqual(jobs.map(() => "failed"));
        expect(sends).toBe(0);
        expect(ledOn()).toBe(before);
      } else {
        expect(state).toEqual(["done"]);
        // The change, and the one undo if it was reverted.
        expect(sends).toBe(reverted ? 2 : 1);
        expect(made).toHaveLength(reverted ? 2 : 1);
        expect(ledOn()).toBe(reverted ? before : !before);
      }
      if (after) {
        expect(row(first, jobs[0]!).rollbackState).toBe(
          reverted ? "reverted" : after === "keep" ? "kept" : "expired",
        );
      }
      first.gate.clearWritesStopped();
      await first.kill();
    },
  );
});
