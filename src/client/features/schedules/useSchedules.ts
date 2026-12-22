import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { NETWORK_POLL_MS } from "@shared/polling";
import { queryKeys } from "@shared/query-keys";
import {
  schedulesViewSchema,
  type ScheduleSave,
  type SchedulesView,
} from "@shared/schemas/schedules";
import { toast } from "sonner";
import { api, ApiError } from "@/lib/api";

export function useSchedules() {
  return useQuery({
    queryKey: queryKeys.schedules,
    queryFn: () => api("/api/schedules", schedulesViewSchema),
    refetchInterval: NETWORK_POLL_MS,
    placeholderData: keepPreviousData,
    retry: false,
  });
}

// Every change answers with the whole view. None of them sends anything to the Deco.
function useChange<V>(run: (v: V) => Promise<SchedulesView>, done: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: run,
    // Shown once, here.
    meta: { handled: true },
    onSuccess: (view) => {
      qc.setQueryData(queryKeys.schedules, view);
      toast.success(done);
    },
    onError: (err) =>
      toast.error(err instanceof ApiError ? err.message : "Could not save the schedule"),
  });
}

export const useSaveSchedule = () =>
  useChange<{ id: number | null; body: ScheduleSave }>(
    ({ id, body }) =>
      api(id === null ? "/api/schedules" : `/api/schedules/${id}`, schedulesViewSchema, {
        method: id === null ? "POST" : "PUT",
        body,
      }),
    "Schedule saved",
  );

export const useToggleSchedule = () =>
  useChange<{ id: number; enabled: boolean }>(
    ({ id, enabled }) =>
      api(`/api/schedules/${id}/enabled`, schedulesViewSchema, {
        method: "POST",
        body: { enabled },
      }),
    "Schedule updated",
  );

export const useDeleteSchedule = () =>
  useChange<number>(
    (id) => api(`/api/schedules/${id}/delete`, schedulesViewSchema, { method: "POST" }),
    "Schedule deleted",
  );
