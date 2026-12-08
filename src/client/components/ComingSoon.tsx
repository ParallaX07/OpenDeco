import { Skeleton } from "@/components/ui/skeleton";

// Placeholder body for a screen that lands in a later version. Skeleton rows
// are sized like a settings list so the page does not jump when it is built.
export function ComingSoon({ message, rows = 4 }: { message: string; rows?: number }) {
  return (
    <div className="flex flex-col gap-3">
      <p className="px-1 text-sm text-ink-muted">{message}</p>
      <div className="overflow-hidden rounded-2xl bg-surface" aria-hidden>
        {Array.from({ length: rows }, (_, i) => (
          <div
            key={i}
            className="flex h-14 items-center gap-3 border-b border-line px-4 last:border-b-0"
          >
            <Skeleton className="size-10 shrink-0 rounded-full" />
            <Skeleton className="h-4 w-1/2" />
          </div>
        ))}
      </div>
    </div>
  );
}
