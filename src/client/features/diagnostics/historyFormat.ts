import type { HistoryOutage, HistoryStat, HistoryTarget } from "@shared/schemas/diagnostics";
import { formatClock, formatDate } from "@/lib/format";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

export const HISTORY_RANGES = [
  { id: "6h", label: "6 h", ms: 6 * HOUR },
  { id: "24h", label: "24 h", ms: DAY },
  { id: "7d", label: "7 days", ms: 7 * DAY },
  { id: "30d", label: "30 days", ms: 30 * DAY },
] as const;
export type HistoryRangeId = (typeof HISTORY_RANGES)[number]["id"];

// "45 s", "12 min", "2 h 5 min", "1 d 3 h". Under a minute still reads as seconds.
export function formatDuration(ms: number): string {
  if (ms < MINUTE) return `${Math.max(0, Math.round(ms / 1000))} s`;
  const days = Math.floor(ms / DAY);
  const hours = Math.floor((ms % DAY) / HOUR);
  const mins = Math.floor((ms % HOUR) / MINUTE);
  if (days) return hours ? `${days} d ${hours} h` : `${days} d`;
  if (hours) return mins ? `${hours} h ${mins} min` : `${hours} h`;
  return `${mins} min`;
}

// 99.93 % (never rounds a non-perfect uptime up to 100).
export function formatUptime(pct: number | null): string {
  if (pct === null) return "n/a";
  if (pct >= 100) return "100 %";
  return `${(Math.floor(pct * 100) / 100).toFixed(2)} %`;
}

export const formatMs = (v: number | null) => (v === null ? "n/a" : `${Math.round(v)} ms`);
export const formatLoss = (v: number | null) =>
  v === null ? "n/a" : `${v < 10 ? v.toFixed(1) : Math.round(v)} %`;

export const hasMeasurement = (s: HistoryStat) => s.ms !== null || s.lossPct !== null;

export type Band = { x1: number; x2: number };

// Outage intervals clipped to the chart window. An open outage runs to the window end.
export function outageBands(outages: HistoryOutage[], from: number, to: number): Band[] {
  return outages
    .map((o) => ({ x1: Math.max(o.start, from), x2: Math.min(o.end ?? to, to) }))
    .filter((b) => b.x2 > b.x1);
}

export function gapBands(gaps: { from: number; to: number }[], from: number, to: number): Band[] {
  return outageBands(
    gaps.map((g) => ({ start: g.from, end: g.to }) as HistoryOutage),
    from,
    to,
  );
}

export const TARGET_LABEL: Record<HistoryTarget, string> = {
  deco: "Deco",
  gateway: "ISP gateway",
  dns: "DNS",
  v4: "Internet (IPv4)",
  v6: "Internet (IPv6)",
};

// "21 Dec 2026, 14:05", in the browser's time zone.
export const formatDateTime = (ms: number) => `${formatDate(ms)}, ${formatClock(ms)}`;
