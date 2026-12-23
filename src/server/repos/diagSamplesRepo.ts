// Connection History samples (the only SQL for the diag_samples table).

import { asc, count, gt, inArray, lt } from "drizzle-orm";
import type { Db } from "../db/client.ts";
import { diagSamples } from "../db/schema.ts";
import { limits } from "../limits.ts";

export type DiagSample = typeof diagSamples.$inferSelect;

// The table mirrored in memory (oldest first): reading a month of rows costs more than the
// whole history API budget (50 ms). Appends, this process's or another's, are fetched by the
// next scan; a rewrite of an old row drops the mirror. One typed array per column, not row
// objects, loaded a chunk at a time: a month of objects kept the idle server over its budget.
// ceiling: see limits.diagHistoryMirrorChunkRows. Another process rewriting or deleting old
// rows is not seen until a restart; only the server does that.
type NumberKey = {
  [K in keyof DiagSample]: DiagSample[K] extends number | null ? K : never;
}[keyof DiagSample];
type TextKey = Exclude<keyof DiagSample, NumberKey>;

const TEXT_KEYS = ["inetStatus", "dialStatus", "linkStatus"] as const satisfies TextKey[];
const NUMBER_KEYS = [
  "ts",
  "decoMs",
  "decoLoss",
  "gatewayMs",
  "gatewayLoss",
  "dnsMs",
  "dnsLoss",
  "v4Ms",
  "v4Loss",
  "v6Ms",
  "v6Loss",
] as const satisfies NumberKey[];

type Mirror = {
  length: number;
  capacity: number;
  numbers: Float64Array[]; // by NUMBER_KEYS; NaN is null (SQLite stores no NaN)
  texts: Uint16Array[]; // by TEXT_KEYS; index into `words`
  words: (string | null)[]; // the few distinct status strings
};
const mirrors = new WeakMap<Db, Mirror>();

// Sized for the rows already stored, so loading them never regrows (and discards) a column.
const emptyMirror = (rows: number): Mirror => {
  const capacity = rows + limits.diagHistoryMirrorChunkRows;
  return {
    length: 0,
    capacity,
    numbers: NUMBER_KEYS.map(() => new Float64Array(capacity)),
    texts: TEXT_KEYS.map(() => new Uint16Array(capacity)),
    words: [null],
  };
};

function grow(m: Mirror): void {
  m.capacity += limits.diagHistoryMirrorChunkRows;
  const bigger = <T extends Float64Array | Uint16Array>(old: T, next: T): T => {
    next.set(old);
    return next;
  };
  m.numbers = m.numbers.map((a) => bigger(a, new Float64Array(m.capacity)));
  m.texts = m.texts.map((a) => bigger(a, new Uint16Array(m.capacity)));
}

function push(m: Mirror, row: DiagSample): void {
  if (m.length === m.capacity) grow(m);
  NUMBER_KEYS.forEach((key, c) => (m.numbers[c]![m.length] = row[key] ?? NaN));
  TEXT_KEYS.forEach((key, c) => {
    let word = m.words.indexOf(row[key]);
    if (word < 0) word = m.words.push(row[key]) - 1;
    m.texts[c]![m.length] = word;
  });
  m.length++;
}

// One object literal, not a loop over the keys: every row then has the same shape, which the
// per-sample reads in historyOutages.ts need to stay fast.
function rowAt({ numbers, texts, words }: Mirror, i: number): DiagSample {
  const num = (c: number) => {
    const x = numbers[c]![i]!;
    return Number.isNaN(x) ? null : x;
  };
  const text = (c: number) => words[texts[c]![i]!]!;
  return {
    ts: numbers[0]![i]!,
    inetStatus: text(0),
    dialStatus: text(1),
    linkStatus: text(2),
    decoMs: num(1),
    decoLoss: num(2),
    gatewayMs: num(3),
    gatewayLoss: num(4),
    dnsMs: num(5),
    dnsLoss: num(6),
    v4Ms: num(7),
    v4Loss: num(8),
    v6Ms: num(9),
    v6Loss: num(10),
  };
}

// Index of the first row at or after `ts`.
function lowerBound(m: Mirror, ts: number): number {
  const times = m.numbers[0]!;
  let lo = 0;
  let hi = m.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (times[mid]! < ts) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

const lastTs = (m: Mirror) => (m.length ? m.numbers[0]![m.length - 1]! : -1);

function mirrored(db: Db): Mirror {
  let m = mirrors.get(db);
  const loading = !m;
  m ??= emptyMirror(db.select({ n: count() }).from(diagSamples).get()!.n);
  mirrors.set(db, m);
  for (;;) {
    const newer = db
      .select()
      .from(diagSamples)
      .where(gt(diagSamples.ts, lastTs(m)))
      .orderBy(asc(diagSamples.ts))
      .limit(limits.diagHistoryMirrorChunkRows)
      .all();
    for (const row of newer) push(m, row);
    if (newer.length < limits.diagHistoryMirrorChunkRows) break;
  }
  // The load filled SQLite's page cache with pages the mirror now stands in for.
  if (loading) db.$client.pragma("shrink_memory");
  return m;
}

export const diagSamplesRepo = {
  // One row per timestamp; a repeat of the same ms replaces it.
  insert(db: Db, row: DiagSample): void {
    const m = mirrors.get(db);
    if (m && row.ts <= lastTs(m)) mirrors.delete(db);
    db.insert(diagSamples)
      .values(row)
      .onConflictDoUpdate({ target: diagSamples.ts, set: row })
      .run();
  },
  // Oldest first, `from` and `to` inclusive (epoch ms). Each pass builds its rows one at a
  // time, so a caller that keeps none holds no copy of the history.
  scan(db: Db, from: number, to: number): Iterable<DiagSample> {
    const m = mirrored(db);
    const start = lowerBound(m, from);
    const end = lowerBound(m, to + 1);
    return {
      *[Symbol.iterator]() {
        for (let i = start; i < end; i++) yield rowAt(m, i);
      },
    };
  },
  // The same rows as an array.
  range(db: Db, from: number, to: number): DiagSample[] {
    return [...diagSamplesRepo.scan(db, from, to)];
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
    const m = mirrors.get(db);
    if (m && changes > 0) {
      for (const column of [...m.numbers, ...m.texts]) column.copyWithin(0, changes, m.length);
      m.length = Math.max(0, m.length - changes);
    }
    return changes;
  },
};
