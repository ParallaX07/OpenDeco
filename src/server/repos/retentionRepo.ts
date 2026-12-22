import { and, inArray, lt } from "drizzle-orm";
import type { Db } from "../db/client.ts";
import { auditLog, events, sessions, snapshots, writeJobs } from "../db/schema.ts";
import { limits } from "../limits.ts";
import { diagSamplesRepo } from "./diagSamplesRepo.ts";
import { schedulesRepo } from "./schedulesRepo.ts";
import { speedTestsRepo } from "./speedTestsRepo.ts";

export const retentionRepo = {
  // Deletes snapshots, events and finished write jobs (with their audit rows)
  // older than their retention, and expired panel login sessions. Jobs still in flight are never touched.
  // `now` is epoch ms.
  sweep(
    db: Db,
    now: number,
  ): {
    snapshots: number;
    events: number;
    writeJobs: number;
    sessions: number;
    diagSamples: number;
    speedTests: number;
    scheduleRuns: number;
  } {
    const s = db
      .delete(snapshots)
      .where(lt(snapshots.readAt, now - limits.snapshotRetentionMs))
      .run();
    const e = db
      .delete(events)
      .where(lt(events.at, now - limits.eventRetentionMs))
      .run();
    const old = db
      .select({ id: writeJobs.id })
      .from(writeJobs)
      .where(
        and(
          inArray(writeJobs.state, ["done", "restored", "failed"]),
          lt(writeJobs.updatedAt, now - limits.writeJobRetentionMs),
        ),
      )
      .all()
      .map((r) => r.id);
    if (old.length > 0) {
      db.delete(auditLog).where(inArray(auditLog.jobId, old)).run();
      db.delete(writeJobs).where(inArray(writeJobs.id, old)).run();
    }
    const samples = diagSamplesRepo.deleteBefore(db, now - limits.diagHistoryRetentionMs);
    const speed = speedTestsRepo.deleteBefore(db, now - limits.speedTestRetentionMs);
    const runs = schedulesRepo.deleteRunsBefore(db, now - limits.scheduleRunRetentionMs);
    const expired = db.delete(sessions).where(lt(sessions.expiresAt, now)).run().changes;
    return {
      snapshots: s.changes,
      events: e.changes,
      writeJobs: old.length,
      sessions: expired,
      diagSamples: samples,
      speedTests: speed,
      scheduleRuns: runs,
    };
  },
};
