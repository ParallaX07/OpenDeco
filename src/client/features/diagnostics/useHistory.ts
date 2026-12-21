import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { queryKeys } from "@shared/query-keys";
import { historyResultSchema } from "@shared/schemas/diagnostics";
import { api } from "@/lib/api";
import { HISTORY_RANGES, type HistoryRangeId } from "./historyFormat";

const REFETCH_MS = 60_000;

export const useHistory = (range: HistoryRangeId) =>
  useQuery({
    queryKey: queryKeys.diagnosticsHistory(range),
    queryFn: () => {
      const ms = HISTORY_RANGES.find((r) => r.id === range)!.ms;
      const to = Date.now();
      return api(`/api/diagnostics/history?from=${to - ms}&to=${to}`, historyResultSchema);
    },
    placeholderData: keepPreviousData,
    refetchInterval: REFETCH_MS,
    staleTime: 30_000,
  });
