import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { NETWORK_POLL_MS } from "@shared/polling";
import { queryKeys } from "@shared/query-keys";
import {
  firewallViewSchema,
  ipv6ClientsViewSchema,
  ipv6ViewSchema,
  jobStartedSchema,
  type FirewallRule,
  type FirewallView,
  type Ipv6Settings,
  type Ipv6View,
} from "@shared/schemas/ipv6";
import { toast } from "sonner";
import { api, ApiError } from "@/lib/api";
import { useJobsStore } from "@/stores/jobs";

const common = {
  refetchInterval: NETWORK_POLL_MS,
  placeholderData: keepPreviousData,
  retry: false,
} as const;

export function useIpv6() {
  return useQuery({
    queryKey: queryKeys.ipv6,
    queryFn: ({ signal }) => api("/api/ipv6", ipv6ViewSchema, { signal }),
    ...common,
  });
}

export function useIpv6Firewall() {
  return useQuery({
    queryKey: queryKeys.ipv6Firewall,
    queryFn: ({ signal }) => api("/api/ipv6/firewall", firewallViewSchema, { signal }),
    ...common,
  });
}

// Read only while asked for (the add form is open, or rules need device names), never
// polled. The read makes the Deco ping its neighbours, so focus and reconnect don't repeat it.
export function useIpv6Clients(enabled: boolean) {
  return useQuery({
    queryKey: queryKeys.ipv6Clients,
    queryFn: ({ signal }) => api("/api/ipv6/clients", ipv6ClientsViewSchema, { signal }),
    enabled,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
}

// POST a write; the answer is the job ids, which the write status area follows
// (the first is tracked here; a queued second one is picked up from /api/status).
// `confirm` is the text the user typed in the confirmation dialog.
type WithConfirm<T> = T & { confirm: string };

function useStart<V extends { confirm: string }>(path: string, body: (v: V) => unknown) {
  const track = useJobsStore((s) => s.track);
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: V) => api(path, jobStartedSchema, { method: "POST", body: body(v) }),
    onSuccess: ({ jobId, warning }) => {
      track(jobId);
      if (warning) toast.error(warning, { duration: Infinity });
    },
    onError: (err) => {
      toast.error(err instanceof ApiError ? err.message : "Could not start the change");
      // A refusal such as "settings changed" means the screen is out of date.
      void qc.invalidateQueries({ queryKey: queryKeys.ipv6 });
    },
  });
}

export const useSaveIpv6 = (view: Ipv6View) =>
  useStart<WithConfirm<{ settings: Ipv6Settings; acceptUnverified: boolean }>>(
    "/api/ipv6/settings",
    (v) => ({
      settings: v.settings,
      version: view.version,
      confirm: v.confirm,
      ...(v.acceptUnverified && { acceptUnverified: true }),
    }),
  );

export const useAddRule = (view: FirewallView) =>
  useStart<WithConfirm<{ rule: FirewallRule }>>("/api/ipv6/firewall/add", (v) => ({
    rule: v.rule,
    basedOn: view.read,
    confirm: v.confirm,
  }));

// `basedOn` is the list as it was when the rule was opened, so a list that changed since is refused.
export const useEditRule = () =>
  useStart<WithConfirm<{ id: string; rule: FirewallRule; basedOn: FirewallView["read"] }>>(
    "/api/ipv6/firewall/edit",
    (v) => ({ id: v.id, rule: v.rule, basedOn: v.basedOn, confirm: v.confirm }),
  );

export const useRemoveRule = (view: FirewallView) =>
  useStart<WithConfirm<{ id: string }>>("/api/ipv6/firewall/remove", (v) => ({
    id: v.id,
    basedOn: view.read,
    confirm: v.confirm,
  }));
