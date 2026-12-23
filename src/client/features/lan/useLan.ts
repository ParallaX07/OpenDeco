import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { NETWORK_POLL_MS } from "@shared/polling";
import { queryKeys } from "@shared/query-keys";
import { ddnsViewSchema, jobStartedSchema, switchViewSchema } from "@shared/schemas/nat";
import {
  portForwardingViewSchema,
  type PfEditRequest,
  type PfFields,
} from "@shared/schemas/portForwarding";
import { dhcpViewSchema, type DhcpFields } from "@shared/schemas/dhcp";
import { lanIpViewSchema, type LanIpFields } from "@shared/schemas/lanIp";
import {
  staticRoutesViewSchema,
  type RouteAddRequest,
  type RouteEditRequest,
} from "@shared/schemas/staticRoutes";
import { toast } from "sonner";
import { api, ApiError } from "@/lib/api";
import { useJobsStore } from "@/stores/jobs";

const common = {
  refetchInterval: NETWORK_POLL_MS,
  placeholderData: keepPreviousData,
  retry: false,
} as const;

export const usePortForwarding = () =>
  useQuery({
    queryKey: queryKeys.portForwarding,
    queryFn: ({ signal }) => api("/api/port-forwarding", portForwardingViewSchema, { signal }),
    ...common,
  });
export const useSwitch = (kind: "upnp" | "sip-alg") =>
  useQuery({
    queryKey: kind === "upnp" ? queryKeys.upnp : queryKeys.sipAlg,
    queryFn: ({ signal }) => api(`/api/${kind}`, switchViewSchema, { signal }),
    ...common,
  });
export const useDdns = () =>
  useQuery({
    queryKey: queryKeys.ddns,
    queryFn: ({ signal }) => api("/api/ddns", ddnsViewSchema, { signal }),
    ...common,
  });
export const useStaticRoutes = () =>
  useQuery({
    queryKey: queryKeys.staticRoutes,
    queryFn: ({ signal }) => api("/api/static-routes", staticRoutesViewSchema, { signal }),
    ...common,
  });

// POST a write; the job's progress shows in the write status toast.
function usePost<V>(path: string, key: readonly string[], body: (v: V) => unknown) {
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
      void qc.invalidateQueries({ queryKey: key });
    },
  });
}

const id = <V>(v: V) => v;
const pfKey = queryKeys.portForwarding;
export const useAddPortForward = () => usePost<PfFields>("/api/port-forwarding", pfKey, id);
export const useEditPortForward = () =>
  usePost<PfEditRequest>("/api/port-forwarding/edit", pfKey, id);
export const useRemovePortForward = () =>
  usePost<{ id: string }>("/api/port-forwarding/remove", pfKey, id);

export const useSaveSwitch = (kind: "upnp" | "sip-alg") =>
  usePost<{ enable: boolean }>(
    `/api/${kind}/save`,
    kind === "upnp" ? queryKeys.upnp : queryKeys.sipAlg,
    id,
  );
export const useDdnsOff = () => usePost<void>("/api/ddns/off", queryKeys.ddns, () => ({}));

const rtKey = queryKeys.staticRoutes;
export const useAddRoute = () => usePost<RouteAddRequest>("/api/static-routes", rtKey, id);
export const useEditRoute = () => usePost<RouteEditRequest>("/api/static-routes/edit", rtKey, id);
export const useRemoveRoute = () => usePost<{ id: string }>("/api/static-routes/remove", rtKey, id);

export const useDhcp = () =>
  useQuery({
    queryKey: queryKeys.dhcp,
    queryFn: ({ signal }) => api("/api/dhcp", dhcpViewSchema, { signal }),
    ...common,
  });
export const useLanIp = () =>
  useQuery({
    queryKey: queryKeys.lanIp,
    queryFn: ({ signal }) => api("/api/lan-ip", lanIpViewSchema, { signal }),
    ...common,
  });
// The save carries the version of the read the form was built on (the server refuses a stale one).
export const useSaveDhcp = (version: string) =>
  usePost<{ settings: DhcpFields; confirm: string }>("/api/dhcp/save", queryKeys.dhcp, (v) => ({
    ...v,
    version,
  }));
export const useSaveLanIp = (version: string) =>
  usePost<{ settings: LanIpFields; confirm: string }>("/api/lan-ip/save", queryKeys.lanIp, (v) => ({
    ...v,
    version,
  }));
