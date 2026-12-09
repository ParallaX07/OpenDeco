// WIRELESS_SET (0x4008) is one opcode for two risk levels, so the gate sorts
// every body itself (docs/safety.md guarded tier; docs/protocol/wifi.md):
//   guest: a partial {band: {guest: {...}}} on both bands, nothing else. A
//          normal write: no typed word.
//   main:  a body with a `host` key, the full 5-key object per band. Guarded:
//          the typed word, every call.
// Everything else is refused: `radio`, `backhaul`, `iot`, a guest and a host
// change together, the whole GET object, unknown keys, and any body that
// turns both bands' main network off. Pure.

import {
  GUEST_DURATIONS,
  MAIN_SECURITIES,
  WIFI_BANDS,
  passwordSchema,
  ssidSchema,
} from "../../shared/schemas/wifi.ts";
import type { Grade } from "../deco/registry.ts";

// Every WIRELESS_SET shape has its own evidence grade (docs/protocol/wifi.md
// "Confidence"). The gate refuses a shape below m4-verified unless it allows
// unverified, whatever the opcode's grade is. Promote a shape here, only with
// the evidence in docs/capabilities.md; promote the WIRELESS_SET registry
// entry with the first one (the port checks that grade, not the shape).
export type WirelessShape =
  | "guest-enable"
  | "guest-text" // ssid, password, security
  | "guest-duration"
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
  "main-text": "m4-verified",
  "main-security": "inferred", // wpa2 <-> wpa2+wpa not run
  "main-hide": "m4-verified",
  band: "m4-verified",
};

export type WirelessClass =
  | { kind: "guest"; shapes: WirelessShape[] }
  | { kind: "main" }
  | { kind: "refused"; why: string };

const HOST_KEYS = ["enable", "ssid", "password", "encryption_mode", "enable_hide_ssid"] as const;
const GUEST_KEYS = ["enable", "ssid", "password", "encryption_mode", "access_duration"] as const;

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
    if (nks.length !== 1 || (nks[0] !== "guest" && nks[0] !== "host")) {
      return refused(`${band} must carry exactly one of guest or host (no radio, backhaul or iot)`);
    }
    const net = b[nks[0]!];
    if (!isObj(net)) return refused(`${band}.${nks[0]} is not an object`);
    kinds.add(nks[0]);
    nets.push(net);
  }
  if (kinds.size > 1) return refused("a guest and a main-network change cannot go together");
  const same = (key: string) =>
    nets.every((n) => JSON.stringify(n[key]) === JSON.stringify(nets[0]![key]));

  if (kinds.has("guest")) {
    // Both bands, the same value (docs/protocol/wifi.md "Both bands at once").
    if (keys.length !== 2) return refused("a guest change goes to both bands");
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
