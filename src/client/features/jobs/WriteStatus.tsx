import { useQuery, useQueryClient } from "@tanstack/react-query";
import { DONE_LINGER_MS, JOB_POLL_MS } from "@shared/polling";
import { queryKeys } from "@shared/query-keys";
import { jobViewSchema } from "@shared/schemas/jobs";
import { useEffect } from "react";
import { toast } from "sonner";
import { useCountdown } from "@/hooks/useCountdown";
import { useStatus } from "@/hooks/useStatus";
import { api } from "@/lib/api";
import { isSettled, useJobsStore } from "@/stores/jobs";
import { showJobToast } from "./jobToast";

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
    for (const queryKey of [
      queryKeys.status,
      queryKeys.overview,
      queryKeys.clients,
      queryKeys.ipv6,
      queryKeys.wifi,
    ]) {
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
  const qc = useQueryClient();
  // The answer comes back as the new job view, so the toast moves on at once.
  const answer = (action: "keep" | "revert") => {
    if (!current) return;
    api(`/api/jobs/${current.id}/${action}`, jobViewSchema, { method: "POST" })
      .then((view) => useJobsStore.getState().setCurrent(view))
      .catch((err: unknown) => toast.error(err instanceof Error ? err.message : "failed"))
      .finally(() => void qc.invalidateQueries({ queryKey: queryKeys.job(current.id) }));
  };
  useEffect(() => {
    if (current) {
      showJobToast(current, secondsLeft, clear, {
        keep: () => answer("keep"),
        revert: () => answer("revert"),
      });
    }
    // answer closes over `current`, which is a dependency already
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [current, secondsLeft, clear]);
}
