// Panel schedules and their runs (the only SQL for those tables).

import { and, asc, desc, eq, inArray, isNotNull, lt, lte, notInArray, sql } from "drizzle-orm";
import type { RunStatus } from "../../shared/schemas/schedules.ts";
import type { Db } from "../db/client.ts";
import { scheduleRuns, schedules } from "../db/schema.ts";

export type ScheduleRow = typeof schedules.$inferSelect;
export type NewScheduleRow = typeof schedules.$inferInsert;
export type ScheduleRunRow = typeof scheduleRuns.$inferSelect;

const UNFINISHED: RunStatus[] = ["pending", "sending"];

export const schedulesRepo = {
  list(db: Db): ScheduleRow[] {
    return db.select().from(schedules).orderBy(asc(schedules.id)).all();
  },
  get(db: Db, id: number): ScheduleRow | undefined {
    return db.select().from(schedules).where(eq(schedules.id, id)).get();
  },
  insert(db: Db, row: NewScheduleRow): ScheduleRow {
    return db.insert(schedules).values(row).returning().get();
  },
  update(db: Db, id: number, set: Partial<NewScheduleRow>): void {
    db.update(schedules).set(set).where(eq(schedules.id, id)).run();
  },
  // An edit: only if the row is still at `revision`, which moves on. False otherwise.
  revise(db: Db, id: number, revision: number, set: Partial<NewScheduleRow>): boolean {
    return (
      db
        .update(schedules)
        .set({ ...set, revision: sql`${schedules.revision} + 1` })
        .where(and(eq(schedules.id, id), eq(schedules.revision, revision)))
        .run().changes === 1
    );
  },
  // Off: whatever the revision, which moves on so a run in progress sees it.
  switchOff(db: Db, id: number, now: number): void {
    db.update(schedules)
      .set({
        enabled: false,
        nextRunAt: null,
        failures: 0,
        pausedReason: null,
        updatedAt: now,
        revision: sql`${schedules.revision} + 1`,
      })
      .where(eq(schedules.id, id))
      .run();
  },
  remove(db: Db, id: number): void {
    db.delete(schedules).where(eq(schedules.id, id)).run(); // runs cascade
  },
  due(db: Db, now: number): ScheduleRow[] {
    return db
      .select()
      .from(schedules)
      .where(
        and(
          eq(schedules.enabled, true),
          isNotNull(schedules.nextRunAt),
          lte(schedules.nextRunAt, now),
        ),
      )
      .orderBy(asc(schedules.nextRunAt), asc(schedules.id))
      .all();
  },

  // Undefined when that due time already has a run.
  insertRun(db: Db, row: typeof scheduleRuns.$inferInsert): ScheduleRunRow | undefined {
    return db.insert(scheduleRuns).values(row).onConflictDoNothing().returning().get();
  },
  updateRun(db: Db, id: number, set: Partial<typeof scheduleRuns.$inferInsert>): void {
    db.update(scheduleRuns).set(set).where(eq(scheduleRuns.id, id)).run();
  },
  unfinishedRuns(db: Db): ScheduleRunRow[] {
    return db.select().from(scheduleRuns).where(inArray(scheduleRuns.status, UNFINISHED)).all();
  },
  lastRun(db: Db, scheduleId: number): ScheduleRunRow | undefined {
    return db
      .select()
      .from(scheduleRuns)
      .where(eq(scheduleRuns.scheduleId, scheduleId))
      .orderBy(desc(scheduleRuns.dueAt))
      .limit(1)
      .get();
  },
  // Newest first.
  recentRuns(db: Db, limit: number): ScheduleRunRow[] {
    return db
      .select()
      .from(scheduleRuns)
      .orderBy(desc(scheduleRuns.dueAt), desc(scheduleRuns.id))
      .limit(limit)
      .all();
  },
  deleteRunsBefore(db: Db, before: number): number {
    return db
      .delete(scheduleRuns)
      .where(and(lt(scheduleRuns.dueAt, before), notInArray(scheduleRuns.status, UNFINISHED)))
      .run().changes;
  },
};
