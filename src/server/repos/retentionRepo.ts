import { and, inArray, lt } from "drizzle-orm";
import type { Db } from "../db/client.ts";
import { auditLog, events, snapshots, writeJobs } from "../db/schema.ts";
import { limits } from "../limits.ts";

export const retentionRepo = {
  // Deletes snapshots, events and finished write jobs (with their audit rows)
  // older than their retention. Jobs still in flight are never touched.
  // `now` is epoch ms.
  sweep(db: Db, now: number): { snapshots: number; events: number; writeJobs: number } {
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
    return { snapshots: s.changes, events: e.changes, writeJobs: old.length };
  },
};
