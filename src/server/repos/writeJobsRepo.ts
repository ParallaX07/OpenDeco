import { asc, eq, inArray } from "drizzle-orm";
import type { Db } from "../db/client.ts";
import { writeJobs, type WriteJobState } from "../db/schema.ts";

export type WriteJobRow = typeof writeJobs.$inferSelect;
export type NewWriteJob = Omit<
  typeof writeJobs.$inferInsert,
  | "id"
  | "state"
  | "error"
  | "busyUntil"
  | "restoreAttempted"
  | "snapshotId"
  | "snapshotIdsJson"
  | "restoreJson"
  | "hostKey"
>;
export type WriteJobPatch = Partial<
  Pick<
    WriteJobRow,
    | "state"
    | "error"
    | "busyUntil"
    | "restoreAttempted"
    | "snapshotId"
    | "snapshotIdsJson"
    | "restoreJson"
    | "hostKey"
  >
>;

export const IN_FLIGHT: readonly WriteJobState[] = [
  "queued",
  "snapshotting",
  "sending",
  "router_busy",
  "verifying",
];

export const writeJobsRepo = {
  create(db: Db, job: NewWriteJob): number {
    return db.insert(writeJobs).values(job).returning({ id: writeJobs.id }).get().id;
  },

  // Creates a job only when no job that is still in flight belongs to another
  // gate (another process: a live script and the server must not both write).
  // `owned` are this gate's own ids. BEGIN IMMEDIATE, so two processes cannot
  // both pass the check. Returns undefined when another gate's job is running.
  createIfIdle(db: Db, job: NewWriteJob, owned: ReadonlySet<number>): number | undefined {
    return db.transaction(
      (tx) => {
        const busy = tx
          .select({ id: writeJobs.id })
          .from(writeJobs)
          .where(inArray(writeJobs.state, [...IN_FLIGHT]))
          .all()
          .some((r) => !owned.has(r.id));
        if (busy) return undefined;
        return tx.insert(writeJobs).values(job).returning({ id: writeJobs.id }).get().id;
      },
      { behavior: "immediate" },
    );
  },

  get(db: Db, id: number): WriteJobRow | undefined {
    return db.select().from(writeJobs).where(eq(writeJobs.id, id)).get();
  },

  update(db: Db, id: number, patch: WriteJobPatch, now: number): WriteJobRow {
    return db
      .update(writeJobs)
      .set({ ...patch, updatedAt: now })
      .where(eq(writeJobs.id, id))
      .returning()
      .get();
  },

  // Oldest first, so a restart resumes jobs in the order they were made.
  listByStates(db: Db, states: readonly WriteJobState[]): WriteJobRow[] {
    return db
      .select()
      .from(writeJobs)
      .where(inArray(writeJobs.state, [...states]))
      .orderBy(asc(writeJobs.id))
      .all();
  },
};
