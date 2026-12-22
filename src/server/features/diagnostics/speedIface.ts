// The interface a Speed Test leaves through: its link speed (to refuse an impossible result) and
// its sent-bytes counter (to bound the upload figure). Linux sysfs; anything unknown is null and
// the check is skipped. ceiling: the IPv4 default route; a test that goes out over IPv6 through a
// different interface would be compared with the wrong one.

import { readFileSync } from "node:fs";

export type Iface = { speedMbps: number | null; txBytes: () => number | null };

// The interface of the lowest-metric default route in /proc/net/route.
export function defaultRouteIface(table: string): string | null {
  let best: { name: string; metric: number } | null = null;
  for (const line of table.split("\n").slice(1)) {
    const [name, dest, , , , , metric, mask] = line.trim().split(/\s+/);
    if (!name || dest !== "00000000" || mask !== "00000000") continue;
    if (!best || Number(metric) < best.metric) best = { name, metric: Number(metric) };
  }
  return best?.name ?? null;
}

function readNumber(path: string): number | null {
  try {
    const n = Number(readFileSync(path, "utf8").trim());
    // A link that is down or has no speed (Wi-Fi, tunnels) reads -1 or errors.
    return Number.isFinite(n) && n >= 0 ? n : null;
  } catch {
    return null;
  }
}

export function outgoingIface(): Iface {
  let name: string | null = null;
  try {
    name = defaultRouteIface(readFileSync("/proc/net/route", "utf8"));
  } catch {
    // not Linux
  }
  if (name === null) return { speedMbps: null, txBytes: () => null };
  const dir = `/sys/class/net/${name}`;
  return {
    speedMbps: readNumber(`${dir}/speed`) || null,
    txBytes: () => readNumber(`${dir}/statistics/tx_bytes`),
  };
}
