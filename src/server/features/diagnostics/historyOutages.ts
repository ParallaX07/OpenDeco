// Connection History, pure: what the samples say. Turns probe-loop rows into outage
// intervals (the same layer wording as the decision table), "no data" gaps, the
// averaged points the timeline draws and a summary. No clock, no SQL.

import type {
  DiagLayer,
  HistoryOutage,
  HistoryPoint,
  HistoryStat,
  HistorySummary,
  HistoryTarget,
} from "../../../shared/schemas/diagnostics.ts";
import { HISTORY_TARGETS } from "../../../shared/schemas/diagnostics.ts";
import type { DiagSample } from "../../repos/diagSamplesRepo.ts";
import { NODE_CAUSES } from "./appWording.ts";

type Down = { layer: DiagLayer; cause: string; source: HistoryOutage["source"] };

const PEER_DOWN = 100;

// How much a sample says about the cause: the Deco's own word beats what this computer
// could not reach, and that beats not reaching the Deco at all.
const RANK: Record<HistoryOutage["source"], number> = {
  deco_unreachable: 0,
  internet_unreachable: 1,
  deco_offline: 2,
};
// The outage takes its cause from the most telling of its samples.
const sharpen = (o: HistoryOutage, { layer, cause, source }: Down) => {
  if (RANK[source] > RANK[o.source]) Object.assign(o, { layer, cause, source });
};

// Why this sample is an outage, or null when it is fine or says too little to tell
// (nothing measured, or only some packets lost: that is slow, not down).
// gatewaySeen: the gateway answered in an earlier sample of the range. Without that, its silence
// proves nothing (it may never answer a ping), so it is not blamed.
export function classifySample(s: DiagSample, gatewaySeen = false): Down | null {
  if (s.inetStatus === "offline") {
    if (s.linkStatus === "unplugged") {
      return { layer: "wan_port", cause: NODE_CAUSES.unplugged!.title, source: "deco_offline" };
    }
    if (s.dialStatus !== null && s.dialStatus !== "connected" && s.dialStatus !== "unknown") {
      return { layer: "pppoe", cause: "No internet session", source: "deco_offline" };
    }
    return {
      layer: "isp_gateway",
      cause: "The ISP session is up but the internet is down",
      source: "deco_offline",
    };
  }
  // Every public target we could measure lost everything.
  const publicLost = s.v4Loss === PEER_DOWN && (s.v6Loss === null || s.v6Loss === PEER_DOWN);
  if (!publicLost) return null;
  if (s.decoLoss === PEER_DOWN) {
    return {
      layer: "deco_lan",
      cause: "The Deco can't be reached from this computer",
      source: "deco_unreachable",
    };
  }
  if (s.gatewayLoss === PEER_DOWN && gatewaySeen) {
    return {
      layer: "isp_gateway",
      cause: "The ISP gateway doesn't answer",
      source: "internet_unreachable",
    };
  }
  if (s.gatewayLoss !== null && s.gatewayLoss !== PEER_DOWN) {
    return { layer: "beyond", cause: "ISP upstream problem", source: "internet_unreachable" };
  }
  return {
    layer: "beyond",
    cause:
      s.inetStatus === null
        ? "Cause unknown (the Deco's status wasn't recorded)"
        : "No internet beyond the Deco",
    source: "internet_unreachable",
  };
}

export type OutageOpts = {
  intervalMs: number;
  // Samples further apart than this: the panel was not running.
  gapMs: number;
  now: number;
};

export function deriveOutages(
  samples: Iterable<DiagSample>,
  { intervalMs, gapMs, now }: OutageOpts,
): { outages: HistoryOutage[]; gaps: { from: number; to: number }[] } {
  const raw: HistoryOutage[] = [];
  const gaps: { from: number; to: number }[] = [];
  let open: HistoryOutage | null = null;
  let prev: DiagSample | undefined;
  let gatewaySeen = false;
  const close = (end: number | null) => {
    if (open) raw.push({ ...open, end });
    open = null;
  };
  for (const s of samples) {
    if (prev && s.ts - prev.ts > gapMs) {
      // The panel was down in between: the outage (if any) ends where the data does.
      gaps.push({ from: prev.ts, to: s.ts });
      close(prev.ts + intervalMs);
    }
    const down = classifySample(s, gatewaySeen);
    if (s.gatewayLoss !== null && s.gatewayLoss < PEER_DOWN) gatewaySeen = true;
    if (down && !open) open = { start: s.ts, end: null, ...down };
    else if (down && open) sharpen(open, down);
    else if (open) close(s.ts);
    prev = s;
  }
  if (open && prev) close(now - prev.ts <= gapMs ? null : prev.ts + intervalMs);

  // Flapping: outages one healthy sample apart read as one.
  const outages: HistoryOutage[] = [];
  for (const o of raw) {
    const last = outages.at(-1);
    if (last && last.end !== null && o.start - last.end <= intervalMs) {
      last.end = o.end;
      sharpen(last, o);
    } else outages.push({ ...o });
  }
  return { outages, gaps };
}

const round1 = (n: number | null) => (n === null ? null : Math.round(n * 10) / 10);

const col = {
  deco: ["decoMs", "decoLoss"],
  gateway: ["gatewayMs", "gatewayLoss"],
  dns: ["dnsMs", "dnsLoss"],
  v4: ["v4Ms", "v4Loss"],
  v6: ["v6Ms", "v6Loss"],
} as const satisfies Record<HistoryTarget, readonly [keyof DiagSample, keyof DiagSample]>;
const STAT_KEYS = HISTORY_TARGETS.flatMap((t) => col[t]);

// Averages added up one sample at a time: a month of samples is never held at once.
type Tally = { rows: number; down: number; sum: number[]; n: number[] };
const newTally = (): Tally => ({
  rows: 0,
  down: 0,
  sum: STAT_KEYS.map(() => 0),
  n: STAT_KEYS.map(() => 0),
});
function add(t: Tally, s: DiagSample): void {
  t.rows++;
  if (classifySample(s) !== null) t.down++;
  for (let i = 0; i < STAT_KEYS.length; i++) {
    const x = s[STAT_KEYS[i]!];
    if (x !== null) {
      t.sum[i]! += x;
      t.n[i]!++;
    }
  }
}
const statsOf = (t: Tally): Record<HistoryTarget, HistoryStat> => {
  const mean = (i: number) => round1(t.n[i] ? t.sum[i]! / t.n[i]! : null);
  return Object.fromEntries(
    HISTORY_TARGETS.map((target, i) => [target, { ms: mean(2 * i), lossPct: mean(2 * i + 1) }]),
  ) as Record<HistoryTarget, HistoryStat>;
};

export const bucketSize = (from: number, to: number, intervalMs: number, maxPoints: number) =>
  Math.max(intervalMs, Math.ceil((to - from) / maxPoints));

// Averages the samples into buckets of `bucketMs` starting at `from`.
export function downsample(
  samples: Iterable<DiagSample>,
  from: number,
  bucketMs: number,
): HistoryPoint[] {
  const buckets = new Map<number, { tally: Tally; online: boolean; offline: boolean }>();
  for (const s of samples) {
    const i = Math.floor((s.ts - from) / bucketMs);
    let b = buckets.get(i);
    if (!b) buckets.set(i, (b = { tally: newTally(), online: false, offline: false }));
    add(b.tally, s);
    if (s.inetStatus === "online") b.online = true;
    if (s.inetStatus === "offline") b.offline = true;
  }
  return [...buckets.entries()]
    .toSorted((a, b) => a[0] - b[0])
    .map(([i, b]) => ({
      ts: from + i * bucketMs,
      inet: b.offline ? "offline" : b.online ? "online" : null,
      down: b.tally.down > 0,
      ...statsOf(b.tally),
    }));
}

export function summarize(
  samples: Iterable<DiagSample>,
  outages: readonly HistoryOutage[],
  now: number,
): HistorySummary {
  const all = newTally();
  for (const s of samples) add(all, s);
  return {
    samples: all.rows,
    uptimePct: all.rows ? round1(100 * (1 - all.down / all.rows)) : null,
    outageCount: outages.length,
    outageMs: outages.reduce((sum, o) => sum + Math.max(0, (o.end ?? now) - o.start), 0),
    targets: statsOf(all),
  };
}
