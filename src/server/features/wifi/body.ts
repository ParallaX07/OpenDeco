// The Wi-Fi write bodies, in one place. Pure. Body source: docs/protocol/wifi.md
// (never invent a key). Guest changes are partial deltas on both bands, never
// the whole object; main-network changes are the 5-key host object per band.
// The gate sorts and refuses the result again (gate/wirelessBody.ts).

import type { z } from "zod";
import {
  KBPS_PER_MBPS,
  WIFI_BANDS,
  type WifiBand,
  type guestLimitRequestSchema,
  type guestRequestSchema,
  type iotRequestSchema,
  type mainRequestSchema,
  type scheduleRequestSchema,
  type WirelessRead,
} from "../../../shared/schemas/wifi.ts";
import type { WriteBody } from "../../deco/port.ts";
import { IOT_KEYS, LIMIT_FORM_KEYS } from "../../gate/wirelessBody.ts";

type Obj = Record<string, unknown>;
export type Built = { ok: true; body: WriteBody } | { ok: false; why: string };
const no = (why: string): Built => ({ ok: false, why });
const b64 = (s: string) => Buffer.from(s, "utf8").toString("base64");
const envelope = (params: Obj): Built => ({ ok: true, body: { operation: "set", params } });

// "Atlantis refuses a field the device does not report": every key sent must
// exist in the read, on both bands.
const missingGuestKey = (read: WirelessRead, keys: string[]) =>
  keys.find((k) => WIFI_BANDS.some((b) => !(k in (read[b]?.guest ?? {}))));

export function buildGuestBody(req: z.infer<typeof guestRequestSchema>, read: WirelessRead): Built {
  const g: Obj = {};
  if (req.enabled !== undefined) g.enable = req.enabled;
  if (req.ssid !== undefined) g.ssid = b64(req.ssid);
  if (req.security === "none") {
    g.encryption_mode = "none";
    g.password = "";
  } else if (req.security === "wpa2") {
    // Open -> WPA2 sends the mode and the password in one request.
    if (req.password === undefined) return no("A secured Guest Network needs a password");
    g.encryption_mode = "wpa2";
    g.password = b64(req.password);
  } else if (req.password !== undefined) {
    const open = WIFI_BANDS.some((b) => read[b]?.guest?.encryption_mode !== "wpa2");
    if (open) return no("The Guest Network is open: choose Security WPA2 to set a password");
    g.password = b64(req.password);
  }
  // The app sends the duration as an int, the Deco reads it back as a string.
  if (req.durationSeconds !== undefined) g.access_duration = req.durationSeconds;
  const lacking = missingGuestKey(read, Object.keys(g));
  if (lacking) return no(`The Deco does not report guest ${lacking}`);
  return envelope(Object.fromEntries(WIFI_BANDS.map((b) => [b, { guest: { ...g } }])));
}

const pick = (from: Obj, keys: readonly string[]) =>
  Object.fromEntries(keys.filter((k) => k in from).map((k) => [k, from[k]]));

// Allow Local Access: the one key, the inverse of the switch, on both bands.
export function buildLocalAccessBody(allow: boolean, read: WirelessRead): Built {
  const lacking = missingGuestKey(read, ["host_isolation"]);
  if (lacking) return no("The Deco does not report the guest local access switch");
  return envelope(
    Object.fromEntries(WIFI_BANDS.map((b) => [b, { guest: { host_isolation: !allow } }])),
  );
}

// The app's bandwidth-limit form: the guest basics exactly as read, plus the three limit keys as
// ints. A speed the caller leaves out goes back as read.
export function buildGuestLimitBody(
  req: z.infer<typeof guestLimitRequestSchema>,
  read: WirelessRead,
): Built {
  const params: Obj = {};
  for (const band of WIFI_BANDS) {
    const g = read[band]?.guest as Obj | undefined;
    const limit = g?.bandwidth_limit as Obj | undefined;
    if (!g || !limit || LIMIT_FORM_KEYS.some((k) => k !== "vlan_id" && !(k in g))) {
      return no("The Deco did not report the guest bandwidth limit");
    }
    const kbps = (mbps: number | undefined, cur: unknown) =>
      mbps === undefined ? Number(cur) : mbps * KBPS_PER_MBPS;
    const down = kbps(req.downstreamMbps, limit.downstream_bandwidth);
    const up = kbps(req.upstreamMbps, limit.upstream_bandwidth);
    if (req.enabled && (!(down > 0) || !(up > 0))) return no("Enter both speeds");
    params[band] = {
      guest: {
        ...pick(g, LIMIT_FORM_KEYS),
        bandwidth_limit: {
          enable: req.enabled,
          downstream_bandwidth: down,
          upstream_bandwidth: up,
        },
      },
    };
  }
  return envelope(params);
}

// IoT Network: always the whole `iot` object. The switch turns on 2.4 GHz only and turns off
// both bands (the app's quick switch); name and password go to both, each with its own `enable`.
export function buildIotBody(req: z.infer<typeof iotRequestSchema>, read: WirelessRead): Built {
  const params: Obj = {};
  for (const band of req.enabled === true ? (["band2_4"] as const) : WIFI_BANDS) {
    const cur = read[band]?.iot as Obj | undefined;
    if (!cur || IOT_KEYS.some((k) => !(k in cur)))
      return no("The Deco did not report the IoT Network");
    const iot = pick(cur, [...IOT_KEYS, "vlan_id"]);
    if (req.enabled !== undefined) iot.enable = req.enabled;
    if (req.ssid !== undefined) iot.ssid = b64(req.ssid);
    if (req.password !== undefined) iot.password = b64(req.password);
    if (!iot.password) return no("Set a password first: the IoT Network always has one");
    params[band] = { iot };
  }
  return envelope(params);
}

const HOST_KEYS = ["enable", "ssid", "password", "encryption_mode", "enable_hide_ssid"] as const;

// The band's host object as read, with all 5 keys, or undefined.
function hostOf(read: WirelessRead, band: WifiBand): Obj | undefined {
  const h = read[band]?.host as Obj | undefined;
  // Only the 5 keys: an extra key the Deco may report is never echoed back.
  return h && HOST_KEYS.every((k) => k in h)
    ? Object.fromEntries(HOST_KEYS.map((k) => [k, h[k]]))
    : undefined;
}

export function buildMainBody(req: z.infer<typeof mainRequestSchema>, read: WirelessRead): Built {
  const hosts = Object.fromEntries(WIFI_BANDS.map((b) => [b, hostOf(read, b)])) as Record<
    WifiBand,
    Obj | undefined
  >;
  if (!hosts.band2_4 || !hosts.band5_1) return no("The Deco did not report the main network keys");
  if (req.band !== undefined) {
    // Band on/off: only the toggled band's host object. Never both bands off.
    if (req.band === "band5_1") {
      return no("5 GHz carries the mesh backhaul; its toggle has never been tested");
    }
    const other = WIFI_BANDS.find((b) => b !== req.band)!;
    if (req.bandEnabled === false && hosts[other]!.enable !== true) {
      return no("That would turn off both bands");
    }
    return envelope({ [req.band]: { host: { ...hosts[req.band]!, enable: req.bandEnabled } } });
  }
  if (WIFI_BANDS.some((b) => hosts[b]!.enable !== true)) {
    return no("A band is off: turn both bands on first. Only a Band change is allowed now");
  }
  const patch: Obj = {};
  if (req.ssid !== undefined) patch.ssid = b64(req.ssid);
  if (req.password !== undefined) patch.password = b64(req.password);
  if (req.security !== undefined) patch.encryption_mode = req.security;
  if (req.hidden !== undefined) patch.enable_hide_ssid = req.hidden;
  // Each band keeps its own `enable` as read.
  return envelope(
    Object.fromEntries(WIFI_BANDS.map((b) => [b, { host: { ...hosts[b]!, ...patch } }])),
  );
}

export function buildScheduleBody(
  req: z.infer<typeof scheduleRequestSchema>,
  read: unknown,
): Built {
  const r = read as Obj | null;
  const keys = ["has_set_wifi_schedule", "enable", "time_begin", "time_end", "enable_band2_4"];
  if (!r || keys.some((k) => !(k in r))) return no("The Deco did not report the Wi-Fi schedule");
  // The full 5 keys, `has_set_wifi_schedule` true as the app sends it on save. Turning it off
  // keeps the times as read, so it is never refused for them. Never sent to the test M4 in this form.
  return envelope({
    has_set_wifi_schedule: true,
    enable: req.enabled,
    time_begin: req.enabled ? req.timeBegin : r.time_begin,
    time_end: req.enabled ? req.timeEnd : r.time_end,
    enable_band2_4: req.enabled ? req.keep24GhzOn : r.enable_band2_4,
  });
}
