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

export function writesLabel(writes: readonly string[]): string {
  return writes.length ? writes.join(", ") : "off";
}
