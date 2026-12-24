import { useQueryClient } from "@tanstack/react-query";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { ApiError } from "@/lib/api";

// Shown when a read failed and there is no earlier data to show.
export function Unavailable({ error }: { error: unknown }) {
  const qc = useQueryClient();
  const msg = error instanceof ApiError ? error.message : "Could not load this screen.";
  return (
    <Alert className="justify-items-center gap-2 border-0 bg-transparent px-4 py-10 text-center">
      <AlertTitle className="text-[15px] font-[550]">{msg}</AlertTitle>
      <AlertDescription className="text-[13px] text-ink-muted">
        See the session banner above. This page refreshes on its own.
      </AlertDescription>
      <Button
        variant="secondary"
        size="pill"
        className="mt-2"
        onClick={() => void qc.refetchQueries({ type: "active" })}
      >
        Try again
      </Button>
    </Alert>
  );
}
