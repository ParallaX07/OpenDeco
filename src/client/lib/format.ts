// "14:05" in the viewer's zone, 24 h. Never an en-US string.
export function formatClock(ms: number): string {
  return new Date(ms).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
}

// "7 Dec 2026" (day, month, year).
export function formatDate(ms: number): string {
  return new Date(ms).toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
  });
}

// "Tue, 22 Dec 2026, 23:00" in a named IANA zone (panel-side schedules).
export function formatZoned(ms: number, zone: string): string {
  return new Date(ms).toLocaleString("en-GB", {
    timeZone: zone,
    weekday: "short",
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function writesLabel(writes: readonly string[]): string {
  return writes.length ? writes.join(", ") : "off";
}

// Router speeds are KB/s. "0 KB/s", "812 KB/s", "1.4 MB/s".
export function formatSpeed(kbps: number): string {
  if (kbps < 1000) return `${Math.round(kbps)} KB/s`;
  return `${(kbps / 1024).toFixed(1)} MB/s`;
}

// Router WAN connection types, as the Deco app labels them.
const CONNECTION_TYPES: Record<string, string> = {
  pppoe: "PPPoE",
  dhcp: "Dynamic IP",
  dynamic_ip: "Dynamic IP",
  static: "Static IP",
  static_ip: "Static IP",
  l2tp: "L2TP",
  pptp: "PPTP",
  bigpond: "BigPond",
};

export function connectionTypeLabel(raw: string | null | undefined): string {
  if (!raw) return "n/a";
  return CONNECTION_TYPES[raw.toLowerCase()] ?? raw;
}
