// Bulk client actions: the batch the server runs, mirrored into one sonner toast.

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { BULK_WRITE_MAX_MS, BULK_WRITE_MIN_MS } from "@shared/cadence";
import { DONE_LINGER_MS, JOB_POLL_MS } from "@shared/polling";
import { queryKeys } from "@shared/query-keys";
import {
  bulkViewSchema,
  type BulkAction,
  type BulkBatch,
  type BulkItem,
  type BulkRequest,
} from "@shared/schemas/bulk";
import { createElement, useEffect } from "react";
import { toast } from "sonner";
import { api, ApiError } from "@/lib/api";
import { useJobsStore } from "@/stores/jobs";

export const BULK_TOAST_ID = "bulk-clients";
const PATH = "/api/bulk-clients";

// The write each action sends, for telling the batch's own jobs apart.
export const BULK_WRITE: Record<BulkAction, string> = {
  block: "CLIENT_LIST_BLOCK",
  rename: "CLIENT_LIST_SET",
  reserve: "IP_RESERVATION_LIST_ADD",
};
const WORDS: Record<BulkAction, { doing: string; done: string; name: string }> = {
  block: { doing: "Blocking", done: "Blocked", name: "Block" },
  rename: { doing: "Renaming", done: "Renamed", name: "Rename" },
  reserve: { doing: "Reserving addresses", done: "Reserved addresses", name: "Reserve" },
};

const clients = (n: number) => `${n} ${n === 1 ? "client" : "clients"}`;
const seconds = (ms: number) =>
  ms < 60_000 ? `${Math.round(ms / 1000)} s` : `${Math.ceil(ms / 60_000)} min`;

// "about 50 s to 4 min", for `n` writes one after another.
export const estimate = (n: number): string =>
  `about ${seconds(n * BULK_WRITE_MIN_MS)} to ${seconds(n * BULK_WRITE_MAX_MS)}`;

export const useBulk = () =>
  useQuery({
    queryKey: queryKeys.bulk,
    queryFn: () => api(PATH, bulkViewSchema),
    refetchInterval: (q) => (q.state.data?.batch?.state === "running" ? JOB_POLL_MS : false),
    retry: false,
  });

export function useStartBulk() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (req: BulkRequest) => api(PATH, bulkViewSchema, { method: "POST", body: req }),
    onSuccess: (view) => qc.setQueryData(queryKeys.bulk, view),
    onError: (err) =>
      toast.error(err instanceof ApiError ? err.message : "Could not start the bulk action"),
  });
}

export type BulkToast = {
  kind: "loading" | "success" | "error";
  title: string;
  lines: string[];
};

export function bulkToast(batch: BulkBatch): BulkToast {
  const words = WORDS[batch.action];
  const of = (status: BulkItem["status"]) => batch.items.filter((i) => i.status === status);
  const names = (label: string, list: BulkItem[], why = false) =>
    list.length === 0
      ? []
      : [
          `${label}: ${list
            .map((i) => (why && i.message ? `${i.label} (${i.message})` : i.label))
            .join(", ")}`,
        ];
  const done = of("done");
  const total = batch.items.length;
  if (batch.state === "running") {
    const now = of("sending")[0];
    const left = total - done.length;
    return {
      kind: "loading",
      title: `${words.doing}: ${done.length} of ${total} done`,
      lines: [
        now ? `Now: ${now.label}` : "Waiting for the Deco",
        batch.stopping
          ? "Stopping after this one."
          : `Time left: ${estimate(left)}. Leaving this page does not stop it.`,
        ...names("Done", done),
      ],
    };
  }
  if (done.length === total) {
    return { kind: "success", title: `${words.done}: ${clients(total)}`, lines: [] };
  }
  return {
    kind: "error",
    title: `${words.name} stopped: ${done.length} of ${total} done`,
    lines: [
      ...(batch.stopReason ? [batch.stopReason] : []),
      ...names("Done", done),
      ...names("Failed", of("failed"), true),
      ...names("Unknown", of("unknown"), true),
      ...names("Not tried", of("not_tried")),
    ],
  };
}

// Call once, in the app frame. A batch survives a reload: the server keeps it until this
// toast is closed.
export function useBulkToast(): void {
  const qc = useQueryClient();
  const batch = useBulk().data?.batch ?? null;
  const progress = batch
    ? `${batch.startedAt}:${batch.state}:${batch.items.filter((i) => i.status === "done").length}`
    : null;

  // What the writes changed shows as they land, not only for the jobs the toasts follow.
  useEffect(() => {
    if (!progress) return;
    void qc.invalidateQueries({ queryKey: queryKeys.clients });
    void qc.invalidateQueries({ queryKey: queryKeys.dhcp });
  }, [progress, qc]);

  useEffect(() => {
    if (!batch) return;
    const view = bulkToast(batch);
    const dismiss = () => {
      // A failed job of the batch still in the store would show its own toast now.
      const jobs = useJobsStore.getState();
      if (batch.items.some((i) => i.jobId === jobs.current?.id)) jobs.clear();
      void api(`${PATH}/dismiss`, bulkViewSchema, { method: "POST" })
        .then((v) => qc.setQueryData(queryKeys.bulk, v))
        .catch(() => undefined);
    };
    const running = view.kind === "loading";
    toast[view.kind](view.title, {
      id: BULK_TOAST_ID,
      description:
        view.lines.length === 0
          ? undefined
          : createElement(
              "span",
              { className: "flex max-h-40 flex-col overflow-y-auto" },
              view.lines.map((line) => createElement("span", { key: line }, line)),
            ),
      duration: view.kind === "success" ? DONE_LINGER_MS : Infinity,
      dismissible: !running,
      closeButton: view.kind === "error",
      action:
        running && !batch.stopping
          ? {
              label: "Stop after this one",
              onClick: (e) => {
                e.preventDefault();
                void api(`${PATH}/stop`, bulkViewSchema, { method: "POST" })
                  .then((v) => qc.setQueryData(queryKeys.bulk, v))
                  .catch((err: unknown) =>
                    toast.error(err instanceof Error ? err.message : "Could not stop"),
                  );
              },
            }
          : undefined,
      onDismiss: running ? undefined : dismiss,
      onAutoClose: running ? undefined : dismiss,
    });
  }, [batch, qc]);
}
