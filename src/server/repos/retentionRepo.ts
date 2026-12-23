import { and, inArray, lt, sql } from "drizzle-orm";
import type { Db } from "../db/client.ts";
import { auditLog, events, sessions, snapshots, writeJobs } from "../db/schema.ts";
import { limits } from "../limits.ts";
import { diagSamplesRepo } from "./diagSamplesRepo.ts";
import { schedulesRepo } from "./schedulesRepo.ts";
import { speedTestsRepo } from "./speedTestsRepo.ts";

export const retentionRepo = {
  // Deletes snapshots, events and finished write jobs (with their audit rows)
  // older than their retention, and expired panel login sessions. Jobs still in flight are never
  // touched, nor is the newest snapshot of each read (the backup export needs it).
  // At most `batch` rows per table (speed tests and schedule runs are tiny and go at once);
  // `more` says a table may have rows left. `now` is epoch ms.
  sweep(
    db: Db,
    now: number,
    batch: number = limits.retentionBatchRows,
  ): {
    snapshots: number;
    events: number;
    writeJobs: number;
    sessions: number;
    diagSamples: number;
    speedTests: number;
    scheduleRuns: number;
    more: boolean;
  } {
    const s = db
      .delete(snapshots)
      .where(
        inArray(
          snapshots.id,
          db
            .select({ id: snapshots.id })
            .from(snapshots)
            .where(
              and(
                lt(snapshots.readAt, now - limits.snapshotRetentionMs),
                // A newer row of the same read exists.
                sql`exists (select 1 from ${snapshots} as newer where newer.opcode = ${snapshots.opcode} and (newer.read_at, newer.id) > (${snapshots.readAt}, ${snapshots.id}))`,
              ),
            )
            .limit(batch),
        ),
      )
      .run().changes;
    const e = db
      .delete(events)
      .where(
        inArray(
          events.id,
          db
            .select({ id: events.id })
            .from(events)
            .where(lt(events.at, now - limits.eventRetentionMs))
            .limit(batch),
        ),
      )
      .run().changes;
    const old = db
      .select({ id: writeJobs.id })
      .from(writeJobs)
      .where(
        and(
          inArray(writeJobs.state, ["done", "restored", "failed"]),
          lt(writeJobs.updatedAt, now - limits.writeJobRetentionMs),
        ),
      )
      .limit(batch)
      .all()
      .map((r) => r.id);
    if (old.length > 0) {
      db.delete(auditLog).where(inArray(auditLog.jobId, old)).run();
      db.delete(writeJobs).where(inArray(writeJobs.id, old)).run();
    }
    const samples = diagSamplesRepo.deleteBefore(db, now - limits.diagHistoryRetentionMs, batch);
    const speed = speedTestsRepo.deleteBefore(db, now - limits.speedTestRetentionMs);
    const runs = schedulesRepo.deleteRunsBefore(db, now - limits.scheduleRunRetentionMs);
    const expired = db
      .delete(sessions)
      .where(
        inArray(
          sessions.id,
          db
            .select({ id: sessions.id })
            .from(sessions)
            .where(lt(sessions.expiresAt, now))
            .limit(batch),
        ),
      )
      .run().changes;
    return {
      snapshots: s,
      events: e,
      writeJobs: old.length,
      sessions: expired,
      diagSamples: samples,
      speedTests: speed,
      scheduleRuns: runs,
      more: [s, e, old.length, samples, expired].some((n) => n >= batch),
    };
  },
};
