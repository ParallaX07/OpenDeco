import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { SLOW_POLL_MS } from "@shared/cadence";
import { NETWORK_POLL_MS } from "@shared/polling";
import { queryKeys } from "@shared/query-keys";
import { clientIpv6ViewSchema, clientsViewSchema } from "@shared/schemas/clients";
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

// Separate from the client list, so IPv6 never delays it. Slow poll: the read makes the Deco
// ping its neighbours.
export function useClientIpv6(enabled = true) {
  return useQuery({
    queryKey: queryKeys.clientIpv6,
    queryFn: ({ signal }) => api("/api/client-ipv6", clientIpv6ViewSchema, { signal }),
    ...common,
    refetchInterval: SLOW_POLL_MS,
    enabled,
  });
}
