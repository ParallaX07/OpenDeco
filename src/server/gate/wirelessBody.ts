// WIRELESS_SET (0x4008) is one opcode for two risk levels, so the gate sorts
// every body itself (docs/safety.md guarded tier; docs/protocol/wifi.md):
//   guest: a partial {band: {guest: {...}}} on both bands, nothing else. A
//          normal write: no typed word.
//   main:  a body with a `host` key, the full 5-key object per band. Guarded:
//          the typed word, every call.
//   iot:   the whole `iot` object per band (both bands, or 2.4 GHz alone to turn
//          it on, as the app's quick switch does). A normal write.
// The guest switch "Allow Local Access" (host_isolation, one key) and the guest
// bandwidth limit (the app's whole form) are guest bodies with their own shapes.
// Everything else is refused: `radio`, `backhaul`, two networks in one body, the
// whole GET object, unknown keys, and any body that turns both bands' main
// network off. Pure.

import {
  GUEST_DURATIONS,
  GUEST_ACCESS_DIFFERS_REASON,
  GUEST_ON_REASON,
  IOT_5GHZ_REASON,
  IOT_BANDS_REASON,
  IOT_ON_REASON,
  IOT_SETUP_REASON,
  MAIN_SECURITIES,
  WIFI_BANDS,
  GUEST_LIMIT_MAX_KBPS,
  GUEST_LIMIT_MIN_KBPS,
  passwordSchema,
  ssidSchema,
} from "../../shared/schemas/wifi.ts";
import type { Grade } from "../deco/registry.ts";
import { getPath, sameAt } from "./verify.ts";

// Every WIRELESS_SET shape has its own evidence grade (docs/protocol/wifi.md
// "Confidence"). The gate refuses a shape below m4-verified unless it allows
// unverified, whatever the opcode's grade is. Promote a shape here, only with
// the evidence in docs/capabilities.md; promote the WIRELESS_SET registry
// entry with the first one (the port checks that grade, not the shape).
export type WirelessShape =
  | "guest-enable"
  | "guest-text" // ssid, password, security
  | "guest-duration"
  | "guest-access" // host_isolation
  | "guest-limit" // bandwidth_limit, in the app's form
  | "iot"
  | "main-text" // ssid, password
  | "main-security"
  | "main-hide"
  | "band";
// m4-verified live 2026-12-09 (jobs 29-36, 44-49, docs/capabilities.md). `band` was run on
// band2_4 only: a 5 GHz host toggle is refused (it carries the mesh backhaul, never tested).
export const WIRELESS_SHAPE_GRADES: Readonly<Record<WirelessShape, Grade>> = {
  "guest-enable": "m4-verified",
  "guest-text": "m4-verified",
  "guest-duration": "m4-verified",
  "guest-limit": "m4-verified", // jobs 87-89, 2026-12-22
  "guest-access": "m4-verified", // jobs 99-101, 2026-12-22, Guest Network off
  iot: "m4-verified", // jobs 95-98, 2026-12-22, WPA2; 5 GHz never turned on
  "main-text": "m4-verified",
  "main-security": "inferred", // wpa2 <-> wpa2+wpa not run
  "main-hide": "m4-verified",
  band: "m4-verified",
};

export type WirelessClass =
  | { kind: "guest"; shapes: WirelessShape[] }
  | { kind: "main" }
  | { kind: "iot"; shapes: WirelessShape[] }
  | { kind: "refused"; why: string };

const HOST_KEYS = ["enable", "ssid", "password", "encryption_mode", "enable_hide_ssid"] as const;
const GUEST_KEYS = ["enable", "ssid", "password", "encryption_mode", "access_duration"] as const;
// The app's bandwidth-limit form. `vlan_id` goes only when the read has one.
export const LIMIT_FORM_KEYS = [
  "ssid",
  "password",
  "enable",
  "encryption_mode",
  "vlan_id",
  "bandwidth_limit",
] as const;
const LIMIT_KEYS = ["enable", "downstream_bandwidth", "upstream_bandwidth"] as const;
export const IOT_KEYS = [
  "enable",
  "ssid",
  "password",
  "encryption_mode",
  "enable_wpa3",
  "need_set_vlan",
] as const;

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => v !== null && typeof v === "object" && !Array.isArray(v);
const sameKeys = (o: Obj, allowed: readonly string[]) =>
  Object.keys(o).every((k) => allowed.includes(k));

const GUEST_CHECKS: Record<(typeof GUEST_KEYS)[number], (v: unknown) => boolean> = {
  enable: (v) => typeof v === "boolean",
  ssid: (v) => validSsid(v),
  password: (v) => v === "" || unb64(v) !== undefined, // against the mode below
  encryption_mode: (v) => v === "none" || v === "wpa2",
  access_duration: (v) => (GUEST_DURATIONS as readonly unknown[]).includes(v),
};

const refused = (why: string): WirelessClass => ({ kind: "refused", why });

// Strict standard base64 of UTF-8 text, or undefined.
function unb64(v: unknown): string | undefined {
  if (typeof v !== "string") return undefined;
  const bytes = Buffer.from(v, "base64");
  return bytes.toString("base64") === v ? bytes.toString("utf8") : undefined;
}
const validSsid = (v: unknown) => {
  const t = unb64(v);
  return t !== undefined && ssidSchema.safeParse(t).success;
};
// A secured network needs 8-63 printable ASCII; an open one exactly "".
const validPassword = (v: unknown, mode: unknown) => {
  if (mode === "none") return v === "";
  const t = unb64(v);
  return t !== undefined && passwordSchema.safeParse(t).success;
};

export function classifyWirelessParams(params: unknown): WirelessClass {
  if (!isObj(params)) return refused("the body is not an object");
  const keys = Object.keys(params);
  if (keys.length === 0 || !keys.every((k) => (WIFI_BANDS as readonly string[]).includes(k))) {
    return refused(
      "only band2_4 and band5_1 may be sent (never the whole object, radio or backhaul)",
    );
  }
  const kinds = new Set<string>();
  const nets: Obj[] = [];
  for (const band of keys) {
    const b = params[band];
    if (!isObj(b)) return refused(`${band} is not an object`);
    const nks = Object.keys(b);
    if (nks.length !== 1 || !["guest", "host", "iot"].includes(nks[0]!)) {
      return refused(`${band} must carry exactly one of guest, host or iot (no radio or backhaul)`);
    }
    const net = b[nks[0]!];
    if (!isObj(net)) return refused(`${band}.${nks[0]} is not an object`);
    kinds.add(nks[0]);
    nets.push(net);
  }
  if (kinds.size > 1) return refused("two networks cannot change in one body");
  const same = (key: string) =>
    nets.every((n) => JSON.stringify(n[key]) === JSON.stringify(nets[0]![key]));

  if (kinds.has("iot")) return classifyIot(keys, nets);

  if (kinds.has("guest")) {
    // Both bands, the same value (docs/protocol/wifi.md "Both bands at once").
    if (keys.length !== 2) return refused("a guest change goes to both bands");
    if (nets.some((g) => "host_isolation" in g)) {
      const only = nets.every(
        (g) => Object.keys(g).length === 1 && typeof g.host_isolation === "boolean",
      );
      return only && same("host_isolation")
        ? { kind: "guest", shapes: ["guest-access"] }
        : refused("local access goes alone: host_isolation, the same bool on both bands");
    }
    if (nets.some((g) => "bandwidth_limit" in g)) return classifyLimit(nets, same);
    for (const g of nets) {
      const set = Object.keys(g);
      if (set.length === 0 || !sameKeys(g, GUEST_KEYS)) return refused("unknown or no guest keys");
      for (const k of set) {
        if (!GUEST_CHECKS[k as (typeof GUEST_KEYS)[number]](g[k])) return refused(`bad guest ${k}`);
      }
    }
    if (!GUEST_KEYS.every(same)) return refused("the two bands must carry the same guest values");
    const g = nets[0]!;
    if ("encryption_mode" in g && !("password" in g)) {
      return refused("a security change carries its password (empty when open)");
    }
    if ("password" in g && !validPassword(g.password, g.encryption_mode ?? "wpa2")) {
      return refused('a guest password is 8-63 printable ASCII (base64), "" only when open');
    }
    const shapes = new Set<WirelessShape>();
    if ("enable" in g) shapes.add("guest-enable");
    if ("ssid" in g || "password" in g || "encryption_mode" in g) shapes.add("guest-text");
    if ("access_duration" in g) shapes.add("guest-duration");
    return { kind: "guest", shapes: [...shapes] };
  }

  for (const h of nets) {
    if (!sameKeys(h, HOST_KEYS) || !HOST_KEYS.every((k) => k in h)) {
      return refused("a main-network body carries all 5 host keys");
    }
    if (typeof h.enable !== "boolean" || typeof h.enable_hide_ssid !== "boolean") {
      return refused("bad host enable or enable_hide_ssid");
    }
    if (!validSsid(h.ssid)) return refused("the name is not base64 of 1-32 bytes of text");
    if (!(MAIN_SECURITIES as readonly unknown[]).includes(h.encryption_mode)) {
      return refused("the main network's security is wpa2 or wpa2+wpa");
    }
    if (!validPassword(h.password, h.encryption_mode)) {
      return refused("the main password is 8-63 printable ASCII (base64)");
    }
  }
  if (keys.length === 2) {
    if (!(["ssid", "password", "encryption_mode", "enable_hide_ssid"] as const).every(same)) {
      return refused("the two bands must carry the same name, password, security and hide");
    }
    if (nets.every((n) => n.enable === false)) return refused("both bands would be turned off");
  }
  return { kind: "main" };
}

function classifyLimit(nets: Obj[], same: (key: string) => boolean): WirelessClass {
  for (const g of nets) {
    if (!sameKeys(g, LIMIT_FORM_KEYS) || !LIMIT_FORM_KEYS.every((k) => k === "vlan_id" || k in g)) {
      return refused("a bandwidth limit goes in the app's whole guest form");
    }
    if (typeof g.enable !== "boolean" || !validSsid(g.ssid)) return refused("bad guest form");
    if (g.encryption_mode !== "none" && g.encryption_mode !== "wpa2") {
      return refused("bad guest security");
    }
    if (!validPassword(g.password, g.encryption_mode)) return refused("bad guest password");
    if ("vlan_id" in g && !Number.isInteger(g.vlan_id)) return refused("bad guest vlan_id");
    const l = g.bandwidth_limit;
    if (!isObj(l) || Object.keys(l).length !== LIMIT_KEYS.length || !sameKeys(l, LIMIT_KEYS)) {
      return refused("the limit carries enable, downstream and upstream");
    }
    const int = (v: unknown) => Number.isInteger(v) && (v as number) >= -1;
    if (
      typeof l.enable !== "boolean" ||
      !int(l.downstream_bandwidth) ||
      !int(l.upstream_bandwidth)
    ) {
      return refused("the limit is a bool and two whole numbers of Kbps");
    }
  }
  if (!same("bandwidth_limit")) return refused("the two bands must carry the same limit");
  return { kind: "guest", shapes: ["guest-limit"] };
}

function classifyIot(bands: string[], nets: Obj[]): WirelessClass {
  for (const n of nets) {
    if (!sameKeys(n, [...IOT_KEYS, "vlan_id"]) || !IOT_KEYS.every((k) => k in n)) {
      return refused("an IoT change carries the whole iot object");
    }
    if ([n.enable, n.enable_wpa3, n.need_set_vlan].some((v) => typeof v !== "boolean")) {
      return refused("bad iot switch");
    }
    if ("vlan_id" in n && !Number.isInteger(n.vlan_id)) return refused("bad iot vlan_id");
    if (!validSsid(n.ssid)) return refused("the name is not base64 of 1-32 bytes of text");
    if (typeof n.encryption_mode !== "string" || ["", "none"].includes(n.encryption_mode)) {
      return refused("the IoT Network always has a password");
    }
    if (!validPassword(n.password, n.encryption_mode)) {
      return refused("the IoT password is 8-63 printable ASCII (base64)");
    }
  }
  // One band alone is only the app's quick switch turning 2.4 GHz on.
  if (bands.length === 1 && (bands[0] !== "band2_4" || nets[0]!.enable !== true)) {
    return refused("one band alone only turns the IoT Network on at 2.4 GHz");
  }
  const same = ["ssid", "password", "encryption_mode", "enable_wpa3"].every((k) =>
    nets.every((n) => n[k] === nets[0]![k]),
  );
  if (!same) return refused("the two bands must carry the same name, password and security");
  return { kind: "iot", shapes: ["iot"] };
}

// The only IoT setup written on the test M4 (jobs 95-98): WPA2, no WPA3, no VLAN.
export const iotAsTried = (iot: Record<string, unknown>) =>
  iot.encryption_mode === "wpa2" && iot.enable_wpa3 === false && iot.need_set_vlan === false;

// Both bands must hold the same name and password: an undo writes both back from the snapshot,
// and the classifier refuses a body whose bands differ.
export const iotBandsDiffer = (a: Record<string, unknown>, b: Record<string, unknown>) =>
  a.ssid !== b.ssid || a.password !== b.password;

// The main network's per-band on/off switches between two reads. A write that is not about them
// must leave both as they were (the user keeps a band off by choice). `changed`: it reads the
// other boolean now. `missing`: it cannot be read now (a radio restarting), which is no change.
export function hostSwitches(before: unknown, after: unknown) {
  const changed: string[] = [];
  const missing: string[] = [];
  for (const b of WIFI_BANDS) {
    const was = getPath(before, `${b}.host.enable`);
    const is = getPath(after, `${b}.host.enable`);
    if (typeof was !== "boolean") continue;
    if (typeof is !== "boolean") missing.push(b);
    else if (is !== was) changed.push(b);
  }
  return { changed, missing };
}

// Guest settings a limit write must leave alone though they are not in its body, as paths that
// read differently now. A band whose guest object cannot be read is left to the read-back check.
// (`remain_time` counts by itself and is not compared.)
export function guestLimitSideChanges(before: unknown, after: unknown): string[] {
  return WIFI_BANDS.filter((b) => getPath(after, `${b}.guest`) !== undefined).flatMap((b) =>
    ["access_duration", "host_isolation"]
      .map((k) => `${b}.guest.${k}`)
      .filter((p) => getPath(before, p) !== undefined)
      .filter((p) => !sameAt(p, getPath(before, p), getPath(after, p))),
  );
}

// What puts back only what a guest or IoT body set: the same keys at their snapshot values.
// IoT goes to both bands (each its own `enable`), a form the classifier accepts.
export function wirelessUndoParams(params: Obj, snapshot: unknown): Obj {
  // The Deco reads access_duration and (on some) the limit's speeds as strings, and takes ints.
  const sent = (k: string, v: unknown) => {
    if (k === "access_duration") return Number(v);
    if (k !== "bandwidth_limit" || !isObj(v)) return v;
    return {
      ...v,
      downstream_bandwidth: Number(v.downstream_bandwidth),
      upstream_bandwidth: Number(v.upstream_bandwidth),
    };
  };
  const pick = (from: unknown, keys: readonly string[]) =>
    Object.fromEntries(
      keys.filter((k) => getPath(from, k) !== undefined).map((k) => [k, sent(k, getPath(from, k))]),
    );
  const iot = Object.values(params).some((b) => isObj(b) && "iot" in b);
  return Object.fromEntries(
    (iot ? WIFI_BANDS : (Object.keys(params) as string[])).map((band) => [
      band,
      iot
        ? { iot: pick(getPath(snapshot, `${band}.iot`), [...IOT_KEYS, "vlan_id"]) }
        : {
            guest: pick(
              getPath(snapshot, `${band}.guest`),
              Object.keys((params[band] as { guest: Obj }).guest),
            ),
          },
    ]),
  );
}

// What WIRELESS_SET changes against the Deco's own fresh read (the gate calls
// this after the snapshot, before sending). The body alone cannot tell, e.g.,
// that the other band is already off.
const merge = (cur: unknown, p: unknown): unknown =>
  isObj(cur) && isObj(p)
    ? { ...cur, ...Object.fromEntries(Object.entries(p).map(([k, v]) => [k, merge(cur[k], v)])) }
    : p;

const TEXT_KEYS = ["ssid", "password", "encryption_mode", "enable_hide_ssid"] as const;

export function checkWirelessState(
  params: unknown,
  snapshot: unknown,
): { ok: true; shapes: WirelessShape[] } | { ok: false; why: string } {
  const no = (why: string) => ({ ok: false as const, why });
  const cls = classifyWirelessParams(params);
  if (cls.kind === "refused") return no(cls.why);
  if (!isObj(snapshot) || !isObj(params)) return no("the snapshot is not an object");
  const merged = merge(snapshot, params) as Obj;
  const at = (v: unknown, band: string, net: string): Obj | undefined => {
    const b = isObj(v) ? v[band] : undefined;
    const n = isObj(b) ? b[net] : undefined;
    return isObj(n) ? n : undefined;
  };
  if (cls.kind === "iot") {
    const names = WIFI_BANDS.flatMap((b) => [
      at(snapshot, b, "host")?.ssid,
      at(snapshot, b, "guest")?.ssid,
    ]).map(unb64);
    for (const [band, b] of Object.entries(params) as [string, { iot: Obj }][]) {
      const cur = at(snapshot, band, "iot");
      const sent = b.iot;
      if (!cur) return no(`the Deco reports no IoT network on ${band}`);
      if (Object.keys(sent).some((k) => !(k in cur)) || "vlan_id" in sent !== "vlan_id" in cur) {
        return no(`the iot keys sent are not the keys the Deco reports on ${band}`);
      }
      const moved = ["encryption_mode", "enable_wpa3", "need_set_vlan", "vlan_id"].find(
        (k) => sent[k] !== cur[k],
      );
      if (moved) return no(`iot ${moved} is only ever sent as read`);
      if (!iotAsTried(cur)) return no(IOT_SETUP_REASON);
      // Jobs 95, 96 and 98 sent both bands off; job 97 sent 2.4 GHz alone, only turning it on.
      const bothBands = Object.keys(params).length === 2;
      const tried = bothBands
        ? sent.enable === false
        : sent.ssid === cur.ssid && sent.password === cur.password;
      if (!tried) return no(IOT_ON_REASON);
      if (names.includes(unb64(sent.ssid))) {
        return no("the IoT Network needs a name of its own, not the main or Guest Network's");
      }
    }
    const [low, high] = WIFI_BANDS.map((b) => at(snapshot, b, "iot"));
    if (!low || !high) return no("the Deco does not report the IoT Network on both bands");
    if (!iotAsTried(low) || !iotAsTried(high)) return no(IOT_SETUP_REASON);
    if (iotBandsDiffer(low, high)) return no(IOT_BANDS_REASON);
    if (Object.keys(params).length === 1 && high.enable !== false) return no(IOT_5GHZ_REASON);
    return { ok: true, shapes: cls.shapes };
  }
  if (cls.kind === "guest" && cls.shapes[0] === "guest-access") {
    const known = WIFI_BANDS.every(
      (b) => typeof at(snapshot, b, "guest")?.host_isolation === "boolean",
    );
    if (!known) return no("the Deco reports no local access switch");
    const [a, b] = WIFI_BANDS.map((x) => at(snapshot, x, "guest")!.host_isolation);
    if (a !== b) return no(GUEST_ACCESS_DIFFERS_REASON);
    // jobs 99-101 ran with the Guest Network off on both bands.
    if (WIFI_BANDS.some((b) => at(snapshot, b, "guest")?.enable !== false)) {
      return no(GUEST_ON_REASON);
    }
    return { ok: true, shapes: cls.shapes };
  }
  if (cls.kind === "guest" && cls.shapes[0] === "guest-limit") {
    for (const band of WIFI_BANDS) {
      const cur = at(snapshot, band, "guest");
      const sent = at(params, band, "guest")!;
      const was = cur?.bandwidth_limit;
      if (!cur || !isObj(was)) return no(`the Deco reports no guest limit on ${band}`);
      // jobs 87-89 ran with the Guest Network off; on has never been sent.
      if (cur.enable !== false) return no(GUEST_ON_REASON);
      // Everything but the limit goes exactly as read.
      const moved = LIMIT_FORM_KEYS.filter((k) => k !== "bandwidth_limit").find(
        (k) => sent[k] !== cur[k],
      );
      if (moved) return no(`guest ${moved} is only ever sent as read with a limit`);
      const limit = sent.bandwidth_limit as Obj;
      for (const k of ["downstream_bandwidth", "upstream_bandwidth"]) {
        const v = limit[k] as number;
        if (v !== Number(was[k]) && !(v >= GUEST_LIMIT_MIN_KBPS && v <= GUEST_LIMIT_MAX_KBPS)) {
          return no("a guest limit is 1 to 1000 Mbps");
        }
      }
    }
    return { ok: true, shapes: cls.shapes };
  }
  if (cls.kind === "guest") {
    for (const band of WIFI_BANDS) {
      const g = at(merged, band, "guest");
      const sent = at(params, band, "guest");
      if (!g || !sent) return no(`the Deco reports no guest network on ${band}`);
      const mode = g.encryption_mode;
      if (typeof sent.password === "string" && sent.password !== "" && mode !== "wpa2") {
        return no("a guest password was sent while the Guest Network is open");
      }
      if (mode === "wpa2" && !validPassword(g.password, "wpa2")) {
        return no("the secured Guest Network would have no valid password");
      }
    }
    return { ok: true, shapes: cls.shapes };
  }
  const hosts = WIFI_BANDS.map((b) => at(merged, b, "host"));
  const before = WIFI_BANDS.map((b) => at(snapshot, b, "host"));
  if (hosts.some((h) => !h) || before.some((h) => !h))
    return no("the Deco reports no main network");
  if (!hosts.some((h) => h!.enable === true)) return no("both bands would be turned off");
  if (!TEXT_KEYS.every((k) => hosts[0]![k] === hosts[1]![k])) {
    return no("the two bands would differ in name, password, security or hide");
  }
  const changed = (k: string) =>
    WIFI_BANDS.some((b, i) => isObj(params[b]) && hosts[i]![k] !== before[i]![k]);
  const text = changed("ssid") || changed("password");
  const textual = text || changed("encryption_mode") || changed("enable_hide_ssid");
  if (changed("enable") && textual) return no("change a band on its own");
  if (textual && before.some((h) => h!.enable !== true)) {
    return no("a band is off: turn both bands on first, only a Band change is allowed now");
  }
  const shapes: WirelessShape[] = [];
  if (text) shapes.push("main-text");
  if (changed("encryption_mode")) shapes.push("main-security");
  if (changed("enable_hide_ssid")) shapes.push("main-hide");
  if (changed("enable")) {
    if (isObj(params.band5_1) && hosts[1]!.enable !== before[1]!.enable) {
      return no("5 GHz carries the mesh backhaul; its main network toggle has never been tested");
    }
    shapes.push("band");
  }
  return { ok: true, shapes };
}
