// Speed Test runs (the only SQL for the speed_tests table).

import { desc, lt } from "drizzle-orm";
import type { Db } from "../db/client.ts";
import { speedTests } from "../db/schema.ts";

export type SpeedTestRow = typeof speedTests.$inferSelect;
export type NewSpeedTestRow = typeof speedTests.$inferInsert;

export const speedTestsRepo = {
  insert(db: Db, row: NewSpeedTestRow): SpeedTestRow {
    return db.insert(speedTests).values(row).returning().get();
  },
  // Newest first.
  recent(db: Db, limit: number): SpeedTestRow[] {
    return db.select().from(speedTests).orderBy(desc(speedTests.id)).limit(limit).all();
  },
  latest(db: Db): SpeedTestRow | undefined {
    return speedTestsRepo.recent(db, 1)[0];
  },
  // Deletes runs that finished before `before`; returns how many.
  deleteBefore(db: Db, before: number): number {
    return db.delete(speedTests).where(lt(speedTests.finishedAt, before)).run().changes;
  },
};
