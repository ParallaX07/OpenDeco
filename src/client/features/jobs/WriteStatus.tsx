import { useQuery, useQueryClient } from "@tanstack/react-query";
import { DONE_LINGER_MS, JOB_POLL_MS } from "@shared/polling";
import { queryKeys } from "@shared/query-keys";
import { IPV6_REVERT_ON_WARNING } from "@shared/schemas/ipv6";
import { jobViewSchema } from "@shared/schemas/jobs";
import { useEffect } from "react";
import { toast } from "sonner";
import { TypedConfirmDialog } from "@/components/TypedConfirmDialog";
import { useCountdown } from "@/hooks/useCountdown";
import { useStatus } from "@/hooks/useStatus";
import { api } from "@/lib/api";
import { isSettled, useJobsStore } from "@/stores/jobs";
import { BULK_WRITE, useBulk } from "@/features/clients/useBulk";
import { jobToastId, showJobToast } from "./jobToast";
import { JOB_END_REFRESH_KEYS } from "./refreshKeys";

// Keeps the jobs store in step with the server: tracks the active job from
// /api/status, polls /api/jobs/:id until it ends, clears a done job after a
// short linger, and shows the job as a toast. Call it once, in the app frame. A feature that starts a write calls useJobsStore.track(id).
export function useJobSync() {
  const { data: status } = useStatus();
  const { trackedId, current, track, setCurrent, clear } = useJobsStore();
  const activeJobId = status?.activeJobId ?? null;

  useEffect(() => {
    if (activeJobId !== null) track(activeJobId);
  }, [activeJobId, track]);

  const ended = current !== null && isSettled(current);
  const { data } = useQuery({
    queryKey: queryKeys.job(trackedId ?? 0),
    queryFn: () => api(`/api/jobs/${trackedId}`, jobViewSchema),
    enabled: trackedId !== null && !ended,
    refetchInterval: JOB_POLL_MS,
    retry: false,
  });
  useEffect(() => {
    if (data) setCurrent(data);
  }, [data, setCurrent]);

  useEffect(() => {
    if (current?.state !== "done" || current.rollback?.state === "pending") return;
    const id = setTimeout(clear, DONE_LINGER_MS);
    return () => clearTimeout(id);
  }, [current?.state, current?.rollback?.state, current?.id, clear]);

  // The server caches router reads and drops them when a job ends: refetch
  // every data view then.
  const qc = useQueryClient();
  const endedKey = current && isSettled(current) ? `${current.id}:${current.state}` : null;
  useEffect(() => {
    if (!endedKey) return;
    for (const queryKey of JOB_END_REFRESH_KEYS) {
      void qc.invalidateQueries({ queryKey });
    }
  }, [endedKey, qc]);

  useJobToast();
}

// Mirrors the current job into its toast (jobToast.ts). Call once, with useJobSync.
export function useJobToast() {
  const current = useJobsStore((s) => s.current);
  const clear = useJobsStore((s) => s.clear);
  const pending = current?.rollback?.state === "pending";
  const secondsLeft = useCountdown(
    pending
      ? current.rollback!.deadline
      : current?.state === "router_busy"
        ? current.busyUntil
        : null,
  );
  const answer = useJobAnswer();
  const askRevert = useJobsStore((s) => s.askRevert);
  // A bulk action reports its writes in its own single toast (features/clients/useBulk).
  const batch = useBulk().data?.batch;
  const inBatch =
    !!current &&
    !!batch &&
    (batch.items.some((i) => i.jobId === current.id) ||
      (batch.state === "running" && current.name === BULK_WRITE[batch.action]));
  useEffect(() => {
    if (current && inBatch) toast.dismiss(jobToastId(current));
    else if (current) {
      showJobToast(current, secondsLeft, clear, {
        keep: () => answer(current.id, "keep"),
        // Reverting that turns IPv6 back on asks for the word first (RevertConfirm).
        // The dialog opens on the next tick: opened inside the toast's click, that same
        // press counts as a click outside the dialog and closes it at once.
        revert: () =>
          current.rollback?.revertConfirm
            ? void setTimeout(() => askRevert(current.id), 0)
            : answer(current.id, "revert"),
      });
    }
    // answer and askRevert are stable; `current` is a dependency already
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [current, secondsLeft, clear, inBatch]);
}

// Keep Changes / Revert. The answer comes back as the new job view, so the toast
// moves on at once.
function useJobAnswer() {
  const qc = useQueryClient();
  return (id: number, action: "keep" | "revert", confirm?: string) => {
    api(`/api/jobs/${id}/${action}`, jobViewSchema, {
      method: "POST",
      body: confirm === undefined ? undefined : { confirm },
    })
      .then((view) => useJobsStore.getState().setCurrent(view))
      .catch((err: unknown) => toast.error(err instanceof Error ? err.message : "failed"))
      .finally(() => void qc.invalidateQueries({ queryKey: queryKeys.job(id) }));
  };
}

// Revert of a change that turned IPv6 off: it turns IPv6 back on, which no
// automatic path does, so the user types the word after the outage warning.
// Rendered once, in the app frame.
export function RevertConfirm() {
  const askId = useJobsStore((s) => s.revertAskId);
  const askRevert = useJobsStore((s) => s.askRevert);
  const current = useJobsStore((s) => s.current);
  const answer = useJobAnswer();
  const word = current?.id === askId ? current.rollback?.revertConfirm : null;
  return (
    <TypedConfirmDialog
      open={askId !== null && !!word && current?.rollback?.state === "pending"}
      onOpenChange={(o) => !o && askRevert(null)}
      title="Turn IPv6 back on?"
      description={<p data-testid="revert-on-warning">{IPV6_REVERT_ON_WARNING}</p>}
      expected={word ?? ""}
      confirmLabel="Revert"
      onConfirm={(typed) => {
        if (askId !== null) answer(askId, "revert", typed);
        askRevert(null);
      }}
    />
  );
}
