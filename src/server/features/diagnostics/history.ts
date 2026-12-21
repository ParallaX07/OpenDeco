// GET /api/diagnostics/history: samples for a range as averaged points, the outages
// derived from them, and a summary (see historyOutages.ts).

import type { HistoryResult } from "../../../shared/schemas/diagnostics.ts";
import type { Db } from "../../db/client.ts";
import { limits } from "../../limits.ts";
import { diagSamplesRepo } from "../../repos/diagSamplesRepo.ts";
import { bucketSize, deriveOutages, downsample, summarize } from "./historyOutages.ts";

export function readHistory(db: Db, from: number, to: number, now: number): HistoryResult {
  const samples = diagSamplesRepo.range(db, from, to);
  const intervalMs = limits.diagHistoryIntervalMs;
  const { outages, gaps } = deriveOutages(samples, {
    intervalMs,
    gapMs: limits.diagHistoryGapMs,
    now,
  });
  const bucketMs = bucketSize(from, to, intervalMs, limits.diagHistoryMaxPoints);
  return {
    from,
    to,
    bucketMs,
    intervalMs,
    points: downsample(samples, from, bucketMs),
    outages,
    gaps,
    summary: summarize(samples, outages, now),
  };
}
