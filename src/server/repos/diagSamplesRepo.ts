// Connection History samples (the only SQL for the diag_samples table).

import { and, asc, gte, lt, lte } from "drizzle-orm";
import type { Db } from "../db/client.ts";
import { diagSamples } from "../db/schema.ts";

export type DiagSample = typeof diagSamples.$inferSelect;

export const diagSamplesRepo = {
  // One row per timestamp; a repeat of the same ms replaces it.
  insert(db: Db, row: DiagSample): void {
    db.insert(diagSamples)
      .values(row)
      .onConflictDoUpdate({ target: diagSamples.ts, set: row })
      .run();
  },
  // Oldest first, `from` and `to` inclusive (epoch ms).
  range(db: Db, from: number, to: number): DiagSample[] {
    return db
      .select()
      .from(diagSamples)
      .where(and(gte(diagSamples.ts, from), lte(diagSamples.ts, to)))
      .orderBy(asc(diagSamples.ts))
      .all();
  },
  // Deletes samples older than `before`; returns how many.
  deleteBefore(db: Db, before: number): number {
    return db.delete(diagSamples).where(lt(diagSamples.ts, before)).run().changes;
  },
};
