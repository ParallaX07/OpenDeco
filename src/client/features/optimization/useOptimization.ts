import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { NETWORK_POLL_MS } from "@shared/polling";
import { queryKeys } from "@shared/query-keys";
import { jobStartedSchema } from "@shared/schemas/ipv6";
import { optimizationViewSchema, scanResponseSchema } from "@shared/schemas/optimization";
import { toast } from "sonner";
import { api, ApiError } from "@/lib/api";
import { useJobsStore } from "@/stores/jobs";

// The view never scans: refetching it only reads the Wi-Fi settings.
export const useOptimization = () =>
  useQuery({
    queryKey: queryKeys.optimization,
    queryFn: ({ signal }) => api("/api/optimization", optimizationViewSchema, { signal }),
    refetchInterval: NETWORK_POLL_MS,
    placeholderData: keepPreviousData,
    retry: false,
  });

const failed = (fallback: string) => (err: Error) =>
  toast.error(err instanceof ApiError ? err.message : fallback);

export function useScan() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api("/api/optimization/scan", scanResponseSchema, { method: "POST" }),
    retry: false,
    onError: failed("The scan did not answer"),
    onSettled: () => qc.invalidateQueries({ queryKey: queryKeys.optimization }),
  });
}

export function useOptimize() {
  const track = useJobsStore((s) => s.track);
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (confirm: string) =>
      api("/api/optimization/optimize", jobStartedSchema, {
        method: "POST",
        body: { confirm },
      }),
    retry: false,
    onSuccess: ({ jobId }) => track(jobId),
    onError: failed("Could not start Optimize"),
    onSettled: () => qc.invalidateQueries({ queryKey: queryKeys.optimization }),
  });
}
