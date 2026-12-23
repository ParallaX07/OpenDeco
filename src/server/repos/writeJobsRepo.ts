import { and, asc, desc, eq, gt, gte, inArray, isNull } from "drizzle-orm";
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
  | "requestsSent"
  | "snapshotId"
  | "snapshotIdsJson"
  | "restoreJson"
  | "hostKey"
  | "rollbackState"
  | "rollbackDeadline"
  | "rollbackReason"
  | "rollbackCheckJson"
  | "rollbackJobId"
>;
export type WriteJobPatch = Partial<
  Pick<
    WriteJobRow,
    | "state"
    | "error"
    | "busyUntil"
    | "restoreAttempted"
    | "requestsSent"
    | "snapshotId"
    | "snapshotIdsJson"
    | "restoreJson"
    | "hostKey"
    | "firstSentAt"
    | "rollbackState"
    | "rollbackDeadline"
    | "rollbackReason"
    | "rollbackCheckJson"
    | "rollbackJobId"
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

  // Jobs made after `id`, oldest first (a live script: what this run queued).
  listAfter(db: Db, id: number): WriteJobRow[] {
    return db.select().from(writeJobs).where(gt(writeJobs.id, id)).orderBy(asc(writeJobs.id)).all();
  },

  // The newest job id, 0 when there is none.
  latestId(db: Db): number {
    return (
      db.select({ id: writeJobs.id }).from(writeJobs).orderBy(desc(writeJobs.id)).limit(1).get()
        ?.id ?? 0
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

  // Moves a job's rollback state only when it is still `from` (a keep, a
  // revert and the timer can race). Returns the row, or undefined when it had
  // already moved on.
  moveRollback(
    db: Db,
    id: number,
    from: WriteJobRow["rollbackState"],
    patch: WriteJobPatch,
    now: number,
  ): WriteJobRow | undefined {
    return db
      .update(writeJobs)
      .set({ ...patch, updatedAt: now })
      .where(
        and(
          eq(writeJobs.id, id),
          from === null ? isNull(writeJobs.rollbackState) : eq(writeJobs.rollbackState, from),
        ),
      )
      .returning()
      .get();
  },

  // Any job in flight or any watched write still waiting for Keep Changes or Revert (whoever's).
  anyActive(db: Db): boolean {
    return (
      db
        .select({ id: writeJobs.id })
        .from(writeJobs)
        .where(inArray(writeJobs.state, [...IN_FLIGHT]))
        .limit(1)
        .all().length > 0 ||
      db
        .select({ id: writeJobs.id })
        .from(writeJobs)
        .where(eq(writeJobs.rollbackState, "pending"))
        .limit(1)
        .all().length > 0
    );
  },

  // Whether any job was made or moved at or after `at` (epoch ms).
  // ceiling: a scan; the table holds one row per write by hand. Index updated_at if that grows.
  changedSince(db: Db, at: number): boolean {
    return (
      db
        .select({ id: writeJobs.id })
        .from(writeJobs)
        .where(gte(writeJobs.updatedAt, at))
        .limit(1)
        .get() !== undefined
    );
  },

  listRollbackPending(db: Db): WriteJobRow[] {
    return db
      .select()
      .from(writeJobs)
      .where(eq(writeJobs.rollbackState, "pending"))
      .orderBy(asc(writeJobs.id))
      .all();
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
