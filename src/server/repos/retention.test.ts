import { afterEach, describe, expect, it } from "vite-plus/test";
import { makeTempDb } from "../db/testDb.ts";
import { auditLog, events, snapshots, writeJobs } from "../db/schema.ts";
import { limits } from "../limits.ts";
import { retentionRepo } from "./retentionRepo.ts";

let cleanup: (() => void) | undefined;
afterEach(() => cleanup?.());

describe("retentionRepo.sweep", () => {
  it("removes old snapshots and events and keeps recent ones", () => {
    const t = makeTempDb();
    cleanup = () => t.cleanup();
    const { db } = t;
    const now = 1_800_000_000_000;
    const snap = (readAt: number) => ({ opcode: 1, name: "x", json: "{}", readAt });
    db.insert(snapshots)
      .values([
        snap(now - limits.snapshotRetentionMs - 1),
        snap(now - limits.snapshotRetentionMs + 1),
        snap(now),
      ])
      .run();
    const ev = (at: number) => ({ kind: "client_join", subject: "h", at });
    db.insert(events)
      .values([
        ev(now - limits.eventRetentionMs - 1),
        ev(now - limits.eventRetentionMs + 1),
        ev(now),
      ])
      .run();

    expect(retentionRepo.sweep(db, now)).toEqual({
      snapshots: 1,
      events: 1,
      writeJobs: 0,
      sessions: 0,
      diagSamples: 0,
      speedTests: 0,
      scheduleRuns: 0,
    });
    expect(db.select().from(snapshots).all()).toHaveLength(2);
    expect(db.select().from(events).all()).toHaveLength(2);
    expect(retentionRepo.sweep(db, now)).toEqual({
      snapshots: 0,
      events: 0,
      writeJobs: 0,
      sessions: 0,
      diagSamples: 0,
      speedTests: 0,
      scheduleRuns: 0,
    });
  });

  it("removes old finished write jobs with their audit rows, never jobs in flight", () => {
    const t = makeTempDb();
    cleanup = () => t.cleanup();
    const { db } = t;
    const now = 1_800_000_000_000;
    const old = now - limits.writeJobRetentionMs - 1;
    const job = (state: "done" | "verifying" | "failed", at: number) =>
      db
        .insert(writeJobs)
        .values({ area: "led", opcode: 1, state, requestJson: "{}", createdAt: at, updatedAt: at })
        .returning({ id: writeJobs.id })
        .get().id;
    const oldDone = job("done", old);
    job("verifying", old);
    job("failed", now);
    db.insert(auditLog).values({ jobId: oldDone, opcode: 1, result: "done", at: now }).run();

    expect(retentionRepo.sweep(db, now).writeJobs).toBe(1);
    expect(
      db
        .select()
        .from(writeJobs)
        .all()
        .map((j) => j.state)
        .toSorted(),
    ).toEqual(["failed", "verifying"]);
    expect(db.select().from(auditLog).all()).toHaveLength(0);
  });
});
