import { useBlocker, useRouter, type ShouldBlockFn } from "@tanstack/react-router";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useJobsStore } from "@/stores/jobs";

// Leaving the screen asks; the redirect to login after an expired session does not.
const leaving: ShouldBlockFn = ({ current, next }) =>
  next.pathname !== current.pathname && next.pathname !== "/login";

// Mounted only while there is something to lose, so the blocker (and its
// beforeunload warning) exists only then. No Save here: saving needs its typed word.
function Prompt() {
  const b = useBlocker({ shouldBlockFn: leaving, withResolver: true });
  return (
    <Dialog open={b.status === "blocked"} onOpenChange={(o) => !o && b.reset?.()}>
      <DialogContent showCloseButton={false}>
        <DialogHeader>
          <DialogTitle>Leave without saving?</DialogTitle>
          <DialogDescription>Your changes on this screen have not been saved.</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button type="button" variant="outline" size="pill" onClick={() => b.reset?.()}>
            Keep editing
          </Button>
          <Button
            type="button"
            size="pill"
            className="bg-danger text-brand-fg hover:bg-danger/90"
            onClick={() => b.proceed?.()}
          >
            Discard changes
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

const newestJob = (s: { trackedId: number | null; clearedId: number | null }) =>
  Math.max(s.trackedId ?? 0, s.clearedId ?? 0);

// `current` is the form, `saved` what the Deco last reported (flat objects). Call
// `markSent` when the values are sent: once the server has started a job for them
// they are no longer "unsaved". A refused request starts none, so it keeps asking.
export function useUnsavedGuard<T extends object>(current: T, saved: T, isDirty: boolean) {
  const router = useRouter({ warn: false });
  const job = useJobsStore(newestJob);
  const [sent, setSent] = useState<{ values: T; job: number } | null>(null);
  const differs = (from: T) =>
    (Object.keys(saved) as (keyof T)[]).some((k) => current[k] !== from[k]);
  const unsaved =
    isDirty && differs(saved) && !(sent !== null && job > sent.job && !differs(sent.values));
  return {
    // Outside a router (component tests of one form) there is nothing to block.
    prompt: router && unsaved ? <Prompt /> : null,
    markSent: () => setSent({ values: { ...current }, job: newestJob(useJobsStore.getState()) }),
  };
}
