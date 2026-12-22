import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { queryKeys } from "@shared/query-keys";
import { speedTestListSchema, speedTestResultSchema } from "@shared/schemas/diagnostics";
import { toast } from "sonner";
import { api, ApiError } from "@/lib/api";

// 404 = turned off / not configured: the card hides.
const notConfigured = (err: unknown) => err instanceof ApiError && err.status === 404;
const retry = (count: number, err: unknown) => !notConfigured(err) && count < 1;

function failToast(err: unknown, fallback: string) {
  if (err instanceof ApiError && err.status === 429 && err.retryAt !== undefined) {
    const s = Math.max(1, Math.ceil((err.retryAt - Date.now()) / 1_000));
    toast.error(`${err.message} (try again in ${s > 120 ? `${Math.ceil(s / 60)} min` : `${s} s`})`);
  } else toast.error(err instanceof ApiError ? err.message : fallback);
}

export const useSpeedTests = () =>
  useQuery({
    queryKey: queryKeys.diagnosticsSpeedTest,
    queryFn: () => api("/api/diagnostics/speedtest", speedTestListSchema),
    retry,
    staleTime: 30_000,
  });

// The POST holds the request open while the test runs (about 15 s); the browser waits.
export function useRunSpeedTest() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api("/api/diagnostics/speedtest", speedTestResultSchema, { method: "POST" }),
    onSuccess: () => qc.invalidateQueries({ queryKey: queryKeys.diagnosticsSpeedTest }),
    onError: (err) => failToast(err, "Could not run the speed test"),
  });
}

export { notConfigured };
