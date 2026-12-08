import { ApiError } from "@/lib/api";

// Shown when a read failed and there is no earlier data to show.
export function Unavailable({ error }: { error: unknown }) {
  const msg = error instanceof ApiError ? error.message : "Could not load this screen.";
  return (
    <div className="rounded-2xl bg-surface px-4 py-6" role="alert">
      <p className="text-[15px] font-medium">{msg}</p>
      <p className="mt-1 text-sm text-ink-muted">
        See the session banner above. This page refreshes on its own.
      </p>
    </div>
  );
}
