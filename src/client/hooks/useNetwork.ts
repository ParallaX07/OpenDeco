import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { NETWORK_POLL_MS } from "@shared/polling";
import { queryKeys } from "@shared/query-keys";
import { clientsViewSchema } from "@shared/schemas/clients";
import { overviewInternetViewSchema, overviewNodesViewSchema } from "@shared/schemas/overview";
import { api } from "@/lib/api";

const common = {
  refetchInterval: NETWORK_POLL_MS,
  placeholderData: keepPreviousData,
  retry: false,
} as const;

export function useOverviewInternet() {
  return useQuery({
    queryKey: queryKeys.overviewInternet,
    queryFn: ({ signal }) => api("/api/overview/internet", overviewInternetViewSchema, { signal }),
    ...common,
  });
}

export function useOverviewNodes() {
  return useQuery({
    queryKey: queryKeys.overviewNodes,
    queryFn: ({ signal }) => api("/api/overview/nodes", overviewNodesViewSchema, { signal }),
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
