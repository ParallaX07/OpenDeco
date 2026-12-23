import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { NETWORK_POLL_MS } from "@shared/polling";
import { queryKeys } from "@shared/query-keys";
import { clientsViewSchema } from "@shared/schemas/clients";
import { overviewViewSchema } from "@shared/schemas/overview";
import { api } from "@/lib/api";

const common = {
  refetchInterval: NETWORK_POLL_MS,
  placeholderData: keepPreviousData,
  retry: false,
} as const;

export function useOverview() {
  return useQuery({
    queryKey: queryKeys.overview,
    queryFn: ({ signal }) => api("/api/overview", overviewViewSchema, { signal }),
    ...common,
  });
}

export function useClients() {
  return useQuery({
    queryKey: queryKeys.clients,
    queryFn: ({ signal }) => api("/api/clients", clientsViewSchema, { signal }),
    ...common,
  });
}
