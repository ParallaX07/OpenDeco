// Connection History samples (the only SQL for the diag_samples table).

import { asc, gt, inArray, lt } from "drizzle-orm";
import type { Db } from "../db/client.ts";
import { diagSamples } from "../db/schema.ts";

export type DiagSample = typeof diagSamples.$inferSelect;

// The table mirrored in memory (oldest first): reading a month of rows costs more than the
// whole history API budget (50 ms). Appends, this process's or another's, are fetched by the
// next range(); a rewrite of an old row drops the mirror.
// ceiling: ~43k rows (30 days of minutes), about 10 MB. Another process rewriting or deleting
// old rows is not seen until a restart; only the server does that.
const mirrors = new WeakMap<Db, DiagSample[]>();

// Index of the first row at or after `ts`.
function lowerBound(rows: readonly DiagSample[], ts: number): number {
  let lo = 0;
  let hi = rows.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (rows[mid]!.ts < ts) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function mirrored(db: Db): DiagSample[] {
  const rows = mirrors.get(db) ?? [];
  mirrors.set(db, rows);
  const newer = db
    .select()
    .from(diagSamples)
    .where(gt(diagSamples.ts, rows.at(-1)?.ts ?? -1))
    .orderBy(asc(diagSamples.ts))
    .all();
  for (const row of newer) rows.push(row);
  return rows;
}

export const diagSamplesRepo = {
  // One row per timestamp; a repeat of the same ms replaces it.
  insert(db: Db, row: DiagSample): void {
    const last = mirrors.get(db)?.at(-1);
    if (last && row.ts <= last.ts) mirrors.delete(db);
    db.insert(diagSamples)
      .values(row)
      .onConflictDoUpdate({ target: diagSamples.ts, set: row })
      .run();
  },
  // Oldest first, `from` and `to` inclusive (epoch ms).
  range(db: Db, from: number, to: number): DiagSample[] {
    const rows = mirrored(db);
    return rows.slice(lowerBound(rows, from), lowerBound(rows, to + 1));
  },
  // Deletes the oldest samples older than `before`, at most `max`; returns how many.
  deleteBefore(db: Db, before: number, max: number): number {
    const oldest = db
      .select({ ts: diagSamples.ts })
      .from(diagSamples)
      .where(lt(diagSamples.ts, before))
      .orderBy(asc(diagSamples.ts))
      .limit(max);
    const { changes } = db.delete(diagSamples).where(inArray(diagSamples.ts, oldest)).run();
    // Oldest first, so the mirror loses the same rows from its head.
    if (changes > 0) mirrors.get(db)?.splice(0, changes);
    return changes;
  },
};
