// Wi-Fi service: the view, the password reveal and the writes. Every write goes
// through the gate. Guest and extras are normal writes; a main-network change
// carries the typed word (the gate sorts WIRELESS_SET bodies, gate/wirelessBody.ts).

import type { z } from "zod";
import {
  WIFI_BANDS,
  enableReadSchema,
  scheduleReadSchema,
  wirelessReadSchema,
  type WifiScheduleView,
  type WifiSwitchView,
  type WifiView,
  type WirelessRead,
  type enabledRequestSchema,
  type guestLimitRequestSchema,
  type guestRequestSchema,
  type iotRequestSchema,
  type localAccessRequestSchema,
  type mainRequestSchema,
  type scheduleRequestSchema,
} from "../../../shared/schemas/wifi.ts";
import type { WriteBody } from "../../deco/port.ts";
import type { Gate, WriteSpec } from "../../gate/jobs.ts";
import { leafPaths, pickPaths, getPath } from "../../gate/verify.ts";
import {
  WIRELESS_SHAPE_GRADES,
  checkWirelessState,
  iotAsTried,
  iotBandsDiffer,
  type WirelessShape,
} from "../../gate/wirelessBody.ts";
import { WIFI_SCHEDULE_SHAPE_GRADES } from "../../gate/wifiScheduleBody.ts";
import { decodeText } from "../decode.ts";
import { fromGate, refuse, type Started } from "../ipv6/ipv6.ts";
import { readMeta, ReadsUnavailableError, type Reads } from "../reads.ts";
import {
  buildGuestBody,
  buildGuestLimitBody,
  buildIotBody,
  buildLocalAccessBody,
  buildMainBody,
  buildScheduleBody,
  type Built,
} from "./body.ts";

export type Deps = { reads: Reads; gate: Pick<Gate, "submit"> };

const nonEmpty = (v: string) => (v === "" ? null : v);
const num = (v: unknown) =>
  v === undefined || v === "" || Number.isNaN(Number(v)) ? null : Number(v);

const verified = (s: WirelessShape) => WIRELESS_SHAPE_GRADES[s] === "m4-verified";

const text = (v: unknown) => (typeof v === "string" ? v : "");

function iotView(read: WirelessRead): WifiView["iot"] {
  const bands = WIFI_BANDS.map((b) => read[b]?.iot as Record<string, unknown> | undefined);
  if (bands.some((i) => typeof i?.enable !== "boolean")) return null;
  const [low, high] = bands as Record<string, unknown>[];
  return {
    enabled: low!.enable === true || high!.enable === true,
    bands: { band2_4: low!.enable === true, band5_1: high!.enable === true },
    ssid: decodeText(text(low!.ssid)),
    security: text(low!.encryption_mode),
    hasPassword: typeof low!.password === "string" && low!.password !== "",
    asTried: iotAsTried(low!) && iotAsTried(high!),
    bandsDiffer: iotBandsDiffer(low!, high!),
  };
}

export async function loadWifi(reads: Reads): Promise<WifiView> {
  const w = await reads.get("WIRELESS_GET");
  const read = wirelessReadSchema.parse(w.value);
  // No password is read here at all: the view cannot leak one.
  const host = read.band5_1?.host ?? read.band2_4?.host;
  const guests = WIFI_BANDS.map((b) => read[b]?.guest);
  const guest = guests.find((g) => g) ?? undefined;
  return {
    ...readMeta([w]),
    main: {
      ssid: host?.ssid === undefined ? null : decodeText(host.ssid),
      security: host?.encryption_mode ?? null,
      hidden: typeof host?.enable_hide_ssid === "boolean" ? host.enable_hide_ssid : null,
      bands: {
        band2_4: read.band2_4?.host?.enable ?? null,
        band5_1: read.band5_1?.host?.enable ?? null,
      },
    },
    guest: {
      enabled: guests.every((g) => typeof g?.enable === "boolean")
        ? guests.every((g) => g?.enable === true)
        : null,
      off: guests.every((g) => g?.enable === false),
      ssid: guest?.ssid === undefined ? null : decodeText(guest.ssid),
      security: guest?.encryption_mode ?? null,
      hasPassword: typeof guest?.password === "string" && guest.password !== "",
      durationSeconds: num(guest?.access_duration),
      remainingSeconds: num(guest?.remain_time),
      localAccess: typeof guest?.host_isolation === "boolean" ? !guest.host_isolation : null,
      accessDiffers: guests[0]?.host_isolation !== guests[1]?.host_isolation,
      limit: limitView(guest?.bandwidth_limit),
    },
    iot: iotView(read),
    verified: {
      guestAccess: verified("guest-access"),
      guestLimit: verified("guest-limit"),
      iot: verified("iot"),
    },
  };
}

// A read this firmware doesn't have is "not reported"; any other failure is Unavailable.
async function getIfPresent(reads: Reads, name: string) {
  try {
    const r = await reads.get(name);
    return { value: r.value, meta: readMeta([r]) };
  } catch (err) {
    if (!(err instanceof ReadsUnavailableError && err.absent)) throw err;
    return { value: null, meta: { readAt: Date.now(), stale: false } };
  }
}

export async function loadSwitchView(
  reads: Reads,
  name: "FAST_ROAMING_GET" | "BEAMFORMING_GET",
): Promise<WifiSwitchView> {
  const r = await getIfPresent(reads, name);
  const p = enableReadSchema.safeParse(r.value);
  return { ...r.meta, enabled: p.success ? p.data.enable : null };
}

export async function loadScheduleView(reads: Reads): Promise<WifiScheduleView> {
  const r = await getIfPresent(reads, "WIFI_SCHEDULE_SETTINGS_GET");
  const s = scheduleReadSchema.safeParse(r.value);
  return {
    ...r.meta,
    schedule: s.success
      ? {
          enabled: s.data.enable,
          timeBegin: s.data.time_begin,
          timeEnd: s.data.time_end,
          keep24GhzOn: s.data.enable_band2_4,
        }
      : null,
    verified: {
      scheduleOff: WIFI_SCHEDULE_SHAPE_GRADES["turn-off"] === "m4-verified",
      scheduleOn: WIFI_SCHEDULE_SHAPE_GRADES.on === "m4-verified",
    },
  };
}

function limitView(v: unknown): WifiView["guest"]["limit"] {
  const l = v as Record<string, unknown> | undefined;
  const down = num(l?.downstream_bandwidth);
  const up = num(l?.upstream_bandwidth);
  return typeof l?.enable === "boolean" && down !== null && up !== null
    ? { enabled: l.enable, downstreamKbps: down, upstreamKbps: up }
    : null;
}

// The one place a password leaves the server (the route is behind the panel login).
export async function loadPasswords(reads: Reads) {
  reads.invalidate("WIRELESS_GET");
  const read = wirelessReadSchema.parse((await reads.get("WIRELESS_GET")).value);
  const pick = (v: string | undefined) => (v ? nonEmpty(decodeText(v)) : null);
  return {
    main: pick(read.band5_1?.host?.password ?? read.band2_4?.host?.password),
    guest: pick(read.band5_1?.guest?.password ?? read.band2_4?.guest?.password),
    iot: pick(
      (read.band2_4?.iot as { password?: string } | undefined)?.password ??
        (read.band5_1?.iot as { password?: string } | undefined)?.password,
    ),
  };
}

const wirelessSpec = (body: WriteBody, over: Partial<WriteSpec> = {}): WriteSpec => ({
  area: "wifi",
  write: "WIRELESS_SET",
  read: "WIRELESS_GET",
  body,
  // Only the keys sent: the read-back carries remain_time and retyped numbers too.
  paths: leafPaths(body.params),
  disruptive: true,
  ...over,
});

export async function submit(deps: Deps, spec: WriteSpec, invalidate: string[]): Promise<Started> {
  try {
    const s = deps.gate.submit(spec);
    const finished = s.finished
      .then((job) => [job])
      .finally(() => deps.reads.invalidate(...invalidate));
    return { ok: true, jobId: s.jobId, jobIds: [s.jobId], warning: null, finished };
  } catch (err) {
    return fromGate(err);
  }
}

const refusedBody = (b: Extract<Built, { ok: false }>) => refuse("invalid", b.why, "unsupported");

// A fresh read, never the cache: the body is built from what the Deco holds now.
async function freshWireless(reads: Reads) {
  reads.invalidate("WIRELESS_GET");
  return wirelessReadSchema.parse((await reads.get("WIRELESS_GET")).value);
}

// Guest: a partial on both bands. No typed word: the gate classifies the body as guest-only.
export async function saveGuest(
  deps: Deps,
  req: z.infer<typeof guestRequestSchema>,
  // Values the gate's own read must still hold, or nothing is sent (scheduled runs).
  hold?: Record<string, unknown>,
  // A scheduled off: nobody watches, and putting it back would turn a Guest Network on.
  noPutBack?: boolean,
): Promise<Started> {
  const built = buildGuestBody(req, await freshWireless(deps.reads));
  if (!built.ok) return refusedBody(built);
  const spec = wirelessSpec(built.body, {
    ...(hold && { expectedPaths: { read: "WIRELESS_GET", values: hold } }),
    noPutBack,
  });
  return submit(deps, spec, ["WIRELESS_GET", "CLIENT_LIST_GET"]);
}

// The newer guest and IoT bodies: built from a fresh read, checked against it now so a refusal
// is a 400, and the values not being changed must still hold in the gate's own read. The gate
// refuses every shape below m4-verified.
export async function saveExtra(
  deps: Deps,
  build: (read: WirelessRead) => Built,
): Promise<Started> {
  const read = await freshWireless(deps.reads);
  const built = build(read);
  if (!built.ok) return refusedBody(built);
  const state = checkWirelessState(built.body.params, read);
  if (!state.ok) return refuse("invalid", state.why, "unsupported");
  const unchanged = leafPaths(built.body.params).filter(
    (p) => getPath(built.body.params, p) === getPath(read, p),
  );
  return submit(
    deps,
    wirelessSpec(built.body, {
      expectedPaths: { read: "WIRELESS_GET", values: pickPaths(read, unchanged) },
    }),
    ["WIRELESS_GET", "CLIENT_LIST_GET"],
  );
}
export const saveLocalAccess = (deps: Deps, req: z.infer<typeof localAccessRequestSchema>) =>
  saveExtra(deps, (read) => buildLocalAccessBody(req.localAccess, read));
export const saveGuestLimit = (deps: Deps, req: z.infer<typeof guestLimitRequestSchema>) =>
  saveExtra(deps, (read) => buildGuestLimitBody(req, read));
export const saveIot = (deps: Deps, req: z.infer<typeof iotRequestSchema>) =>
  saveExtra(deps, (read) => buildIotBody(req, read));

// Main network: guarded. The word is the caller's; the keys not being changed
// (and both bands' `enable`) must still hold in the gate's own fresh read.
export async function saveMain(
  deps: Deps,
  req: z.infer<typeof mainRequestSchema>,
): Promise<Started> {
  const read = await freshWireless(deps.reads);
  const built = buildMainBody(req, read);
  if (!built.ok) return refusedBody(built);
  // The gate's own checks against this fresh read, so a refused change is a 400 now,
  // not a failed job later.
  const state = checkWirelessState(built.body.params, read);
  if (!state.ok) return refuse("invalid", state.why, "unsupported");
  const weak = state.shapes.filter((x) => WIRELESS_SHAPE_GRADES[x] !== "m4-verified");
  if (weak.length > 0) {
    return refuse("invalid", `${weak.join(", ")} is not verified on the M4 yet`, "unsupported");
  }
  const unchanged = leafPaths(built.body.params).filter(
    (p) => getPath(built.body.params, p) === getPath(read, p),
  );
  const values = pickPaths(read, [...WIFI_BANDS.map((b) => `${b}.host.enable`), ...unchanged]);
  return submit(
    deps,
    wirelessSpec(built.body, {
      confirm: req.confirm,
      expectedPaths: { read: "WIRELESS_GET", values },
    }),
    ["WIRELESS_GET", "CLIENT_LIST_GET"],
  );
}

// Fast Roaming and Beamforming: one key. Disruptive (radio re-apply): a failed verify stops writes.
const toggle = (
  write: "FAST_ROAMING_SET" | "BEAMFORMING_SET",
  read: "FAST_ROAMING_GET" | "BEAMFORMING_GET",
) =>
  async function (deps: Deps, req: z.infer<typeof enabledRequestSchema>): Promise<Started> {
    deps.reads.invalidate(read);
    if (!enableReadSchema.safeParse((await deps.reads.get(read)).value).success) {
      return refuse("invalid", "The Deco did not report this setting", "unsupported");
    }
    return submit(
      deps,
      {
        area: "wifi",
        write,
        read,
        body: { operation: "set", params: { enable: req.enabled } },
        paths: ["enable"],
        disruptive: true,
      },
      [read],
    );
  };
export const saveFastRoaming = toggle("FAST_ROAMING_SET", "FAST_ROAMING_GET");
export const saveBeamforming = toggle("BEAMFORMING_SET", "BEAMFORMING_GET");

export async function saveSchedule(
  deps: Deps,
  req: z.infer<typeof scheduleRequestSchema>,
): Promise<Started> {
  deps.reads.invalidate("WIFI_SCHEDULE_SETTINGS_GET");
  const current = (await deps.reads.get("WIFI_SCHEDULE_SETTINGS_GET")).value;
  const built = buildScheduleBody(req, current);
  if (!built.ok) return refusedBody(built);
  // Turning it off copies the times and band from a possibly cached read: they must still hold.
  const sent = built.body.params as Record<string, unknown>;
  const copied = req.enabled ? [] : ["time_begin", "time_end", "enable_band2_4"];
  // The gate holds the guards for turning it on (gate/wifiScheduleBody.ts).
  return submit(
    deps,
    {
      area: "wifi",
      write: "WIFI_SCHEDULE_SETTINGS_SET",
      read: "WIFI_SCHEDULE_SETTINGS_GET",
      body: built.body,
      // has_set_wifi_schedule is sent (true) but not verified: the router flips it to true
      // itself on any schedule write (live job 43, 2026-12-09: a write-back of false read back true).
      paths: leafPaths(built.body.params).filter((p) => p !== "has_set_wifi_schedule"),
      disruptive: true,
      confirm: req.confirm,
      expectedPaths: {
        read: "WIFI_SCHEDULE_SETTINGS_GET",
        values: Object.fromEntries(copied.map((k) => [k, sent[k]])),
      },
    },
    ["WIFI_SCHEDULE_SETTINGS_GET", "ECO_MODE_SETTINGS_GET"],
  );
}
