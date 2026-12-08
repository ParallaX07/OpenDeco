import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { STATUS_POLL_MS } from "@shared/polling";
import { queryKeys } from "@shared/query-keys";
import { statusSchema } from "@shared/schemas/status";
import { api } from "@/lib/api";

export function useStatus() {
  return useQuery({
    queryKey: queryKeys.status,
    queryFn: () => api("/api/status", statusSchema),
    refetchInterval: STATUS_POLL_MS,
    placeholderData: keepPreviousData,
    retry: false,
  });
}
