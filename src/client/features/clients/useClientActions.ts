import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { NETWORK_POLL_MS } from "@shared/polling";
import { queryKeys } from "@shared/query-keys";
import {
  blockedViewSchema,
  clientAccessViewSchema,
  clientDetailViewSchema,
  deviceMetaSchema,
  type LinkPriorityRequest,
  reservationViewSchema,
  type DeviceMeta,
} from "@shared/schemas/clients";
import { jobStartedSchema } from "@shared/schemas/ipv6";
import { toast } from "sonner";
import { api, ApiError } from "@/lib/api";
import { useJobsStore } from "@/stores/jobs";

const common = {
  refetchInterval: NETWORK_POLL_MS,
  placeholderData: keepPreviousData,
  retry: false,
} as const;

export function useClientDetail(mac: string) {
  return useQuery({
    queryKey: queryKeys.clientDetail(mac),
    queryFn: ({ signal }) =>
      api(`/api/clients/${encodeURIComponent(mac)}`, clientDetailViewSchema, { signal }),
    ...common,
    // Never show the previous device's detail while this one loads.
    placeholderData: undefined,
  });
}

export function useClientAccess(mac: string) {
  return useQuery({
    queryKey: queryKeys.clientAccess(mac),
    queryFn: ({ signal }) =>
      api(`/api/clients/${encodeURIComponent(mac)}/access`, clientAccessViewSchema, { signal }),
    ...common,
    placeholderData: undefined,
  });
}

// The panel's own database, no router read.
export function useClientMeta(mac: string) {
  return useQuery({
    queryKey: queryKeys.clientMeta(mac),
    queryFn: () => api(`/api/clients/${encodeURIComponent(mac)}/meta`, deviceMetaSchema),
    retry: false,
  });
}

export function useBlocked() {
  return useQuery({
    queryKey: queryKeys.blocked,
    queryFn: ({ signal }) => api("/api/blocked", blockedViewSchema, { signal }),
    ...common,
  });
}

export function useReservations() {
  return useQuery({
    queryKey: queryKeys.reservations,
    queryFn: ({ signal }) => api("/api/reservations", reservationViewSchema, { signal }),
    ...common,
  });
}

// POST a write; the answer is the job id, which the write status area follows.
export function usePost<V>(path: (v: V) => string, body?: (v: V) => unknown) {
  const track = useJobsStore((s) => s.track);
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: V) =>
      api(path(v), jobStartedSchema, { method: "POST", body: body ? body(v) : undefined }),
    onSuccess: ({ jobId, warning }) => {
      track(jobId);
      if (warning) toast.error(warning, { duration: Infinity });
    },
    onError: (err) => {
      toast.error(err instanceof ApiError ? err.message : "Could not start the change");
      void qc.invalidateQueries({ queryKey: queryKeys.clients });
    },
  });
}

const enc = encodeURIComponent;
type Mac = { mac: string };
type MacIp = { mac: string; ip: string };

export const useRename = () =>
  usePost<Mac & { name: string }>(
    (v) => `/api/clients/${enc(v.mac)}/rename`,
    (v) => ({ name: v.name }),
  );
export const useBlock = () => usePost<Mac>((v) => `/api/clients/${enc(v.mac)}/block`);
export const useUnblock = () => usePost<Mac>((v) => `/api/blocked/${enc(v.mac)}/unblock`);
export const useAddReservation = () =>
  usePost<MacIp>(
    () => "/api/reservations",
    (v) => v,
  );
export const useEditReservation = () =>
  usePost<MacIp>(
    () => "/api/reservations/edit",
    (v) => v,
  );
export const useRemoveReservation = () =>
  usePost<Mac>(
    () => "/api/reservations/remove",
    (v) => v,
  );

export const useSetType = () =>
  usePost<Mac & { type: string }>(
    (v) => `/api/clients/${enc(v.mac)}/type`,
    (v) => ({ type: v.type }),
  );
export const useSetMesh = () =>
  usePost<Mac & { enabled: boolean }>(
    (v) => `/api/clients/${enc(v.mac)}/mesh`,
    (v) => ({ enabled: v.enabled }),
  );
export const useSetIsolation = () =>
  usePost<Mac & { enabled: boolean }>(
    (v) => `/api/clients/${enc(v.mac)}/isolation`,
    (v) => ({ enabled: v.enabled }),
  );
export const useSetLink = () =>
  usePost<Mac & LinkPriorityRequest>(
    (v) => `/api/clients/${enc(v.mac)}/link`,
    ({ node, band, confirm }) => ({ node, band, confirm }),
  );
export const useSetPriority = () =>
  usePost<Mac & { seconds: number | null }>(
    (v) => `/api/clients/${enc(v.mac)}/priority`,
    (v) => ({ seconds: v.seconds }),
  );
export const useRemoveClient = () => usePost<Mac>((v) => `/api/clients/${enc(v.mac)}/remove`);
export const useGlobalIsolation = () =>
  usePost<{ enabled: boolean }>(
    () => "/api/client-isolation",
    (v) => v,
  );
export const useClearOffline = () =>
  usePost<{ confirm: string }>(
    () => "/api/offline-clients/clear",
    (v) => v,
  );

// Local alias, notes and tags: saved at once, no router write and no job.
export function useSaveMeta(mac: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (meta: DeviceMeta) =>
      api(`/api/clients/${enc(mac)}/meta`, deviceMetaSchema, { method: "PUT", body: meta }),
    onSuccess: () => {
      toast.success("Saved in this panel");
      void qc.invalidateQueries({ queryKey: queryKeys.clients });
    },
    onError: (err) => toast.error(err instanceof ApiError ? err.message : "Could not save"),
  });
}
