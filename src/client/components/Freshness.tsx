import { formatClock } from "@/lib/format";

// A reserved one-line status under the title, so a stale or refreshed read
// never shifts the layout.
export function Freshness({ readAt, stale }: { readAt?: number; stale?: boolean }) {
  return (
    <p className="mb-2 h-5 px-1 text-[13px] text-ink-muted" aria-live="polite">
      {readAt === undefined
        ? ""
        : stale
          ? `Showing last known data from ${formatClock(readAt)}`
          : `Updated ${formatClock(readAt)}`}
    </p>
  );
}
