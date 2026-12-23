import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { NETWORK_POLL_MS } from "@shared/polling";
import { queryKeys } from "@shared/query-keys";
import { jobStartedSchema } from "@shared/schemas/ipv6";
import {
  ledViewSchema,
  nodesViewSchema,
  rebootScheduleViewSchema,
  type LedSaveRequest,
  type LocationRequest,
  type RebootRequest,
  type ScheduleSaveRequest,
} from "@shared/schemas/nodes";
import { toast } from "sonner";
import { api, ApiError } from "@/lib/api";
import { useJobsStore } from "@/stores/jobs";

const common = {
  refetchInterval: NETWORK_POLL_MS,
  placeholderData: keepPreviousData,
  retry: false,
} as const;

export const useNodes = () =>
  useQuery({
    queryKey: queryKeys.nodes,
    queryFn: ({ signal }) => api("/api/nodes", nodesViewSchema, { signal }),
    ...common,
  });
export const useLed = () =>
  useQuery({
    queryKey: queryKeys.led,
    queryFn: ({ signal }) => api("/api/led", ledViewSchema, { signal }),
    ...common,
  });
export const useRebootSchedule = () =>
  useQuery({
    queryKey: queryKeys.rebootSchedule,
    queryFn: ({ signal }) => api("/api/reboot-schedule", rebootScheduleViewSchema, { signal }),
    ...common,
  });

// POST a write; the job's progress shows in the write status toast.
function usePost<V>(path: string, key: readonly string[]) {
  const track = useJobsStore((s) => s.track);
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: V) => api(path, jobStartedSchema, { method: "POST", body: v }),
    onSuccess: ({ jobId }) => track(jobId),
    onError: (err) => {
      toast.error(err instanceof ApiError ? err.message : "Could not start the change");
      void qc.invalidateQueries({ queryKey: key });
    },
  });
}

export const useSaveLocation = () =>
  usePost<LocationRequest>("/api/nodes/location", queryKeys.nodes);
export const useReboot = () => usePost<RebootRequest>("/api/nodes/reboot", queryKeys.nodes);
export const useSaveLed = () => usePost<LedSaveRequest>("/api/led/save", queryKeys.led);
export const useSaveSchedule = () =>
  usePost<ScheduleSaveRequest>("/api/reboot-schedule/save", queryKeys.rebootSchedule);
