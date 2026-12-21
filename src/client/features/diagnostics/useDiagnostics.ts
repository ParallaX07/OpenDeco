import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { queryKeys } from "@shared/query-keys";
import { clientDiagnosisSchema, diagnosticsResultSchema } from "@shared/schemas/diagnostics";
import { toast } from "sonner";
import { api, ApiError } from "@/lib/api";

// The last run lives in the Query cache only (no fetch of its own), so coming
// back to the screen shows it with its time.
export const useLastDiagnostics = () =>
  useQuery({
    queryKey: queryKeys.diagnostics,
    queryFn: () => Promise.resolve(null),
    enabled: false,
    staleTime: Infinity,
    gcTime: Infinity,
  });

export function useRunDiagnostics() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api("/api/diagnostics/run", diagnosticsResultSchema, { method: "POST" }),
    onSuccess: (result) => qc.setQueryData(queryKeys.diagnostics, result),
    onError: (err) => {
      if (err instanceof ApiError && err.status === 429 && err.retryAt !== undefined) {
        const s = Math.max(1, Math.ceil((err.retryAt - Date.now()) / 1_000));
        toast.error(`Run again in ${s} s`);
      } else {
        toast.error(err instanceof ApiError ? err.message : "Could not run the diagnostics");
      }
    },
  });
}

// 404 (unknown client) and 503 (Deco unreadable) both throw ApiError; the
// section hides on them rather than showing a broken card.
export const useClientDiagnosis = (mac: string, enabled: boolean) =>
  useQuery({
    queryKey: queryKeys.clientDiagnosis(mac),
    queryFn: () => api(`/api/clients/${encodeURIComponent(mac)}/diagnosis`, clientDiagnosisSchema),
    enabled,
    retry: false,
    staleTime: 30_000,
  });
