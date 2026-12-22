// What the gate and the Network Optimization feature remember between requests: the last scan
// (Optimize is only sent on a recent one that asked for it) and the last Optimize's channels.

import type { BandChannel, ScanResult } from "../../shared/schemas/optimization.ts";
import type { Db } from "../db/client.ts";
import { limits } from "../limits.ts";
import { settingsRepo } from "../repos/settingsRepo.ts";

const SCAN = "optimization.scan";
const RESULT = "optimization.result";

export type StoredScan = {
  // When the last scan was sent, answered or not (the minimum gap counts from here).
  attemptedAt: number;
  // The last answer, until Optimize uses it.
  answer: { at: number; result: ScanResult } | null;
};

export type StoredResult = {
  at: number;
  jobId: number;
  before: BandChannel[];
  after: BandChannel[];
  // Other radio, host, guest and IoT fields that read differently after (names only).
  changed: string[];
};

// The scan in flight, and the hold after one that never answered, per database: the gate
// refuses writes and speed tests meanwhile.
const scans = new WeakMap<Db, { running: boolean; holdUntil: number }>();

export const scanGuard = {
  running: (db: Db): boolean => scans.get(db)?.running === true,
  begin: (db: Db) => void scans.set(db, { running: true, holdUntil: 0 }),
  end: (db: Db, holdUntil = 0) => void scans.set(db, { running: false, holdUntil }),
  // Why nothing may be queued behind a scan now, or null.
  blocks(db: Db, now: number): string | null {
    if (scanGuard.running(db)) return "a Wi-Fi scan is running; try again when it has finished";
    return now < (scans.get(db)?.holdUntil ?? 0)
      ? "the last Wi-Fi scan did not answer; wait a minute before trying again"
      : null;
  },
};

export const optimizationStore = {
  scan: (db: Db) => settingsRepo.get(db, SCAN) as StoredScan | undefined,
  setScan: (db: Db, scan: StoredScan, at: number) => settingsRepo.set(db, SCAN, scan, at),
  result: (db: Db) => settingsRepo.get(db, RESULT) as StoredResult | undefined,
  setResult: (db: Db, result: StoredResult) => settingsRepo.set(db, RESULT, result, result.at),
};

export const scanFresh = (answer: StoredScan["answer"], now: number): boolean =>
  answer !== null && now - answer.at <= limits.optimizationScanMaxAgeMs;

// Why Optimize must not be sent now, or null.
export function scanProblem(db: Db, now: number): string | null {
  const answer = optimizationStore.scan(db)?.answer ?? null;
  if (!scanFresh(answer, now)) return "there is no recent scan: scan first";
  return answer!.result.need_optimize ? null : "the last scan found nothing to optimize";
}

// A scan answers one Optimize only: another needs another scan. Returns the used scan's
// `optimize_time` (seconds) for the job's watch.
export function useScan(db: Db, now: number): number {
  const scan = optimizationStore.scan(db);
  if (scan) optimizationStore.setScan(db, { ...scan, answer: null }, now);
  return scan?.answer?.result.optimize_time ?? 0;
}
