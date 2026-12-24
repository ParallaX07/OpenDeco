import { useEffect, useState } from "react";
import { STALE_LABEL_GRACE_MS } from "@shared/cadence";
import { formatClock } from "@/lib/format";

type Meta = { readAt: number; stale: boolean; refreshing?: boolean };

// One line for a screen of several cards: the oldest of what is shown. A card whose fetch
// failed makes it stale, and only all stale ones being read again counts as refreshing.
export function freshnessOf(...queries: { data?: Meta; isError: boolean }[]) {
  const shown = queries.flatMap((q) => (q.data ? [{ ...q.data, failed: q.isError }] : []));
  const old = shown.filter((m) => m.stale || m.failed);
  return {
    readAt: shown.length ? Math.min(...shown.map((m) => m.readAt)) : undefined,
    stale: old.length > 0,
    refreshing: old.length > 0 && old.every((m) => m.refreshing && !m.failed),
  };
}

// Says when the numbers are old, and nothing while they are fresh. The line is
// always reserved, so it never shifts the layout.
// Right after a page header it tucks into the header's bottom padding and lines
// up with the title (which sits 40px in beside the back arrow below lg).
export function Freshness(p: { readAt?: number; stale?: boolean; refreshing?: boolean }) {
  const { readAt, stale } = p;
  // Held back while the follow-up fetch (lib/revalidateStale) has a chance to replace the reply.
  const waiting = !!(stale && p.refreshing);
  const [late, setLate] = useState(false);
  useEffect(() => {
    if (!waiting) return;
    const id = setTimeout(() => setLate(true), STALE_LABEL_GRACE_MS);
    return () => {
      clearTimeout(id);
      setLate(false);
    };
  }, [waiting]);
  return (
    <p
      className="mb-2 h-4 truncate text-xs leading-4 text-ink-muted [:has(>[data-slot=page-header])+&]:-mt-2.5 [[data-slot=page-header]+&]:-mt-2.5 [div[data-slot=page-header]+&]:pl-10 lg:[div[data-slot=page-header]+&]:pl-0"
      aria-live="polite"
    >
      {readAt !== undefined && stale && (late || !waiting)
        ? `Showing last known data from ${formatClock(readAt)}`
        : ""}
    </p>
  );
}
