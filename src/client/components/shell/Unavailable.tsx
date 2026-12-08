import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { ApiError } from "@/lib/api";

// Shown when a read failed and there is no earlier data to show.
export function Unavailable({ error }: { error: unknown }) {
  const msg = error instanceof ApiError ? error.message : "Could not load this screen.";
  return (
    <Alert className="rounded-2xl border-0 bg-surface px-4 py-6">
      <AlertTitle className="text-[15px]">{msg}</AlertTitle>
      <AlertDescription className="text-ink-muted">
        See the session banner above. This page refreshes on its own.
      </AlertDescription>
    </Alert>
  );
}
