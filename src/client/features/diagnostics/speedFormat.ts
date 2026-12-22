// Pure helpers for the Speed Test card.

export function formatMbps(v: number | null): string {
  if (v === null) return "-";
  return `${v >= 100 ? Math.round(v) : v.toFixed(1)} Mbps`;
}

export function formatMs(v: number | null): string {
  return v === null ? "-" : `${v >= 100 ? Math.round(v) : v.toFixed(1)} ms`;
}
