import { useMutation, useQueryClient } from "@tanstack/react-query";
import { queryKeys } from "@shared/query-keys";
import {
  CLEAR_WRITES_CONFIRM,
  okSchema,
  type unlockLoginRequestSchema,
} from "@shared/schemas/status";
import { toast } from "sonner";
import type { z } from "zod";
import { api } from "@/lib/api";
import { useUiStore } from "@/stores/ui";

type Unlock = z.infer<typeof unlockLoginRequestSchema>;

// The session and gate actions the banner and its dialogs call. Errors become
// toasts in the QueryClient's mutation cache (main.tsx).
export function useSessionActions() {
  const qc = useQueryClient();
  const closeDialog = useUiStore((s) => s.closeDialog);
  const refresh = (message: string) => () => {
    toast.success(message);
    // The data views may have been served stale while the session was unusable.
    return Promise.all(
      [queryKeys.status, queryKeys.overview, queryKeys.clients, queryKeys.ipv6].map((queryKey) =>
        qc.invalidateQueries({ queryKey }),
      ),
    );
  };
  const post = (path: string, body?: unknown) => api(path, okSchema, { method: "POST", body });

  return {
    release: useMutation({
      mutationFn: () => post("/api/session/release"),
      onSuccess: refresh("Released for the app"),
    }),
    resume: useMutation({
      mutationFn: () => post("/api/session/resume"),
      onSuccess: refresh("Resuming the Deco session"),
    }),
    unlock: useMutation({
      mutationFn: (body: Unlock) => post("/api/session/unlock-login", body),
      onSuccess: () => {
        closeDialog();
        return refresh("Deco login unlocked")();
      },
    }),
    acceptHostKey: useMutation({
      mutationFn: (fingerprint: string) => post("/api/session/accept-host-key", { fingerprint }),
      onSuccess: () => {
        closeDialog();
        return refresh("Host key accepted")();
      },
    }),
    clearWrites: useMutation({
      mutationFn: (jobId: number) =>
        post("/api/gate/clear-writes-stopped", { jobId, confirm: CLEAR_WRITES_CONFIRM }),
      onSuccess: () => {
        closeDialog();
        return refresh("Writes re-enabled")();
      },
    }),
  };
}
