import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { NETWORK_POLL_MS } from "@shared/polling";
import { queryKeys } from "@shared/query-keys";
import {
  ipv4ViewSchema,
  jobStartedSchema,
  type Ipv4SaveRequest,
  type Ipv4View,
} from "@shared/schemas/ipv4";
import { iptvViewSchema } from "@shared/schemas/iptv";
import { macCloneViewSchema, type MacCloneSettings } from "@shared/schemas/macClone";
import { wanPortViewSchema } from "@shared/schemas/wanPort";
import { toast } from "sonner";
import { api, ApiError } from "@/lib/api";
import { useJobsStore } from "@/stores/jobs";

const common = {
  refetchInterval: NETWORK_POLL_MS,
  placeholderData: keepPreviousData,
  retry: false,
} as const;

export const useIpv4 = () =>
  useQuery({
    queryKey: queryKeys.ipv4,
    queryFn: ({ signal }) => api("/api/ipv4", ipv4ViewSchema, { signal }),
    ...common,
  });
export const useMacClone = () =>
  useQuery({
    queryKey: queryKeys.macClone,
    queryFn: ({ signal }) => api("/api/mac-clone", macCloneViewSchema, { signal }),
    ...common,
  });
export const useWanPort = () =>
  useQuery({
    queryKey: queryKeys.wanPort,
    queryFn: ({ signal }) => api("/api/wan-port", wanPortViewSchema, { signal }),
    ...common,
  });
export const useIptv = () =>
  useQuery({
    queryKey: queryKeys.iptv,
    queryFn: ({ signal }) => api("/api/iptv", iptvViewSchema, { signal }),
    ...common,
  });

type Change =
  | { kind: "ping"; ignorePing: boolean; confirm: string }
  | {
      kind: "settings";
      settings: Extract<Ipv4SaveRequest, { kind: "settings" }>["settings"];
      confirm: string;
    };

// POST a write; the job's progress shows in the write status toast.
export function useSaveIpv4(view: Ipv4View) {
  const track = useJobsStore((s) => s.track);
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: Change) =>
      api("/api/ipv4/save", jobStartedSchema, {
        method: "POST",
        body: { ...v, version: view.version },
      }),
    onSuccess: ({ jobId, warning }) => {
      track(jobId);
      if (warning) toast.error(warning, { duration: Infinity });
    },
    onError: (err) => {
      toast.error(err instanceof ApiError ? err.message : "Could not start the change");
      void qc.invalidateQueries({ queryKey: queryKeys.ipv4 });
    },
  });
}

// POST an Advanced write (MAC Clone, WAN Port, IPTV/VLAN); the job's progress
// shows in the write status toast.
function useSaveAdvanced<B extends object>(path: string, version: string, key: readonly string[]) {
  const track = useJobsStore((s) => s.track);
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: B) => api(path, jobStartedSchema, { method: "POST", body: { ...v, version } }),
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

export const useSaveMacClone = (version: string) =>
  useSaveAdvanced<{ settings: MacCloneSettings; confirm: string }>(
    "/api/mac-clone/save",
    version,
    queryKeys.macClone,
  );
export const useSaveWanPort = (version: string) =>
  useSaveAdvanced<{ mode: "auto" | "fixed"; port?: number; confirm: string }>(
    "/api/wan-port/save",
    version,
    queryKeys.wanPort,
  );
export const useSaveIptv = (version: string) =>
  useSaveAdvanced<{ action: "off"; confirm: string }>("/api/iptv/save", version, queryKeys.iptv);
