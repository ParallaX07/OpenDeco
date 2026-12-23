import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { NETWORK_POLL_MS } from "@shared/polling";
import { queryKeys } from "@shared/query-keys";
import { jobStartedSchema } from "@shared/schemas/ipv6";
import {
  ecoViewSchema,
  wifiPasswordsSchema,
  wifiScheduleViewSchema,
  wifiSwitchViewSchema,
  wifiViewSchema,
  wpsViewSchema,
  type ecoRequestSchema,
  type guestLimitRequestSchema,
  type iotRequestSchema,
  type localAccessRequestSchema,
  type wpsRequestSchema,
} from "@shared/schemas/wifi";
import { toast } from "sonner";
import type { z } from "zod";
import { api, ApiError } from "@/lib/api";
import { isSettled, useJobsStore } from "@/stores/jobs";

export function useWifi() {
  return useQuery({
    queryKey: queryKeys.wifi,
    queryFn: ({ signal }) => api("/api/wifi", wifiViewSchema, { signal }),
    refetchInterval: NETWORK_POLL_MS,
    placeholderData: keepPreviousData,
    retry: false,
  });
}

export function useWifiSwitch(kind: "fast-roaming" | "beamforming") {
  return useQuery({
    queryKey: kind === "beamforming" ? queryKeys.wifiBeamforming : queryKeys.wifiFastRoaming,
    queryFn: ({ signal }) => api(`/api/wifi/${kind}`, wifiSwitchViewSchema, { signal }),
    refetchInterval: NETWORK_POLL_MS,
    placeholderData: keepPreviousData,
    retry: false,
  });
}

export function useWifiSchedule() {
  return useQuery({
    queryKey: queryKeys.wifiSchedule,
    queryFn: ({ signal }) => api("/api/wifi/schedule", wifiScheduleViewSchema, { signal }),
    refetchInterval: NETWORK_POLL_MS,
    placeholderData: keepPreviousData,
    retry: false,
  });
}

export function useEco() {
  return useQuery({
    queryKey: queryKeys.wifiEco,
    queryFn: ({ signal }) => api("/api/wifi/eco", ecoViewSchema, { signal }),
    refetchInterval: NETWORK_POLL_MS,
    placeholderData: keepPreviousData,
    retry: false,
  });
}

// ceiling: the server reads the Deco at most once per 30 s, so a WPS window shows with that lag;
// the app polls every 5 s. Revisit if WPS is enabled and the lag matters.
export function useWps() {
  return useQuery({
    queryKey: queryKeys.wifiWps,
    queryFn: ({ signal }) => api("/api/wifi/wps", wpsViewSchema, { signal }),
    refetchInterval: NETWORK_POLL_MS,
    placeholderData: keepPreviousData,
    retry: false,
  });
}

// The only place a password reaches the client. Fetched on demand, dropped from
// the cache as soon as nothing watches it (gcTime 0), never put in a store.
export function useWifiPasswords(enabled: boolean) {
  return useQuery({
    queryKey: queryKeys.wifiPasswords,
    queryFn: () => api("/api/wifi/passwords", wifiPasswordsSchema),
    enabled,
    gcTime: 0,
    staleTime: 0,
    retry: false,
  });
}

// True while a write job is queued or running: controls wait for it.
export function useJobActive(): boolean {
  return useJobsStore((s) => s.trackedId !== null && !(s.current && isSettled(s.current)));
}

export function useWifiWrite<V>(path: string, body: (v: V) => unknown) {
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
      void qc.invalidateQueries({ queryKey: queryKeys.wifi });
    },
  });
}

export type GuestChange = {
  enabled?: boolean;
  ssid?: string;
  security?: "none" | "wpa2";
  password?: string;
  durationSeconds?: number;
};
export type MainChange = {
  ssid?: string;
  password?: string;
  security?: "wpa2" | "wpa2+wpa";
  hidden?: boolean;
  band?: "band2_4" | "band5_1";
  bandEnabled?: boolean;
};
export type ScheduleChange = {
  enabled: boolean;
  timeBegin: number;
  timeEnd: number;
  keep24GhzOn: boolean;
};

export const useSaveGuest = () => useWifiWrite<GuestChange>("/api/wifi/guest", (v) => v);
export const useSaveMain = () =>
  useWifiWrite<MainChange & { confirm: string }>("/api/wifi/main", (v) => v);
export const useSaveSchedule = () =>
  useWifiWrite<ScheduleChange & { confirm: string }>("/api/wifi/schedule", (v) => v);
export const useSaveFastRoaming = () =>
  useWifiWrite<{ enabled: boolean }>("/api/wifi/fast-roaming", (v) => v);
export const useSaveBeamforming = () =>
  useWifiWrite<{ enabled: boolean }>("/api/wifi/beamforming", (v) => v);
export const useSaveLocalAccess = () =>
  useWifiWrite<z.infer<typeof localAccessRequestSchema>>("/api/wifi/guest/local-access", (v) => v);
export const useSaveGuestLimit = () =>
  useWifiWrite<z.infer<typeof guestLimitRequestSchema>>("/api/wifi/guest/limit", (v) => v);
export const useSaveIot = () =>
  useWifiWrite<z.infer<typeof iotRequestSchema>>("/api/wifi/iot", (v) => v);
export const useSaveEco = () =>
  useWifiWrite<z.infer<typeof ecoRequestSchema>>("/api/wifi/eco", (v) => v);
export const useSaveWps = () =>
  useWifiWrite<z.infer<typeof wpsRequestSchema>>("/api/wifi/wps", (v) => v);
