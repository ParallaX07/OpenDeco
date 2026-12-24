import { useBlocker, useRouter, type ShouldBlockFn } from "@tanstack/react-router";
import { useState } from "react";
import { lazyDialog } from "@/lib/lazy";
import { useJobsStore } from "@/stores/jobs";
import type { UnsavedDialogProps } from "./UnsavedDialog";

// In its own chunk: a form screen does not wait for the dialog library.
const UnsavedDialog = lazyDialog<UnsavedDialogProps>(() =>
  import("./UnsavedDialog").then((m) => m.UnsavedDialog),
);

// Leaving the screen asks; the redirect to login after an expired session does not.
const leaving: ShouldBlockFn = ({ current, next }) =>
  next.pathname !== current.pathname && next.pathname !== "/login";

// Mounted only while there is something to lose, so the blocker (and its
// beforeunload warning) exists only then. No Save here: saving needs its typed word.
function Prompt() {
  const b = useBlocker({ shouldBlockFn: leaving, withResolver: true });
  return (
    <UnsavedDialog
      open={b.status === "blocked"}
      onStay={() => b.reset?.()}
      onLeave={() => b.proceed?.()}
    />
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
