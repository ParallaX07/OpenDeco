// The IPv4 write bodies and what the form shows, in one place. Pure. Body source:
// docs/protocol/wan.md section 1.5-1.6 (app-derived (3.10.795): the app's per-type bodies). Never echo the whole IPV4_GET, never
// `lan`, `service_info` or `ip_info.mac`, never a credential the user did not type.

import { IPV4_TYPES, type Ipv4Read, type Ipv4Settings } from "../../../shared/schemas/ipv4.ts";
import { NOT_VERIFIED_HINT } from "../../../shared/schemas/hints.ts";
import type { WriteBody } from "../../deco/port.ts";
import { IPV4_SHAPE_GRADES, classifyIpv4Params } from "../../gate/ipv4Body.ts";
import { getPath, leafPaths, sameValue } from "../../gate/verify.ts";

type Obj = Record<string, unknown>;

export type ViewSettings = Omit<Ipv4Settings, "password">;
export type FromRead = { settings: ViewSettings; note: null } | { settings: null; note: string };

// The form values for a read, or why the form cannot show it. Static IP has its
// own DNS (no auto-DNS switch); dynamic and PPPoE read `enable_auto_dns`.
export function settingsFromRead(read: Ipv4Read): FromRead {
  const wan = read.wan;
  const no = (note: string): FromRead => ({ settings: null, note });
  if (!wan) return no("The Deco did not report the IPv4 settings.");
  const dial = wan.dial_type;
  if (!(IPV4_TYPES as readonly unknown[]).includes(dial)) {
    return no(`This connection type (${String(dial)}) cannot be changed from the panel yet.`);
  }
  const type = dial as Ipv4Settings["connectionType"];
  const missing = (key: string) => no(`The Deco did not report ${key}, so it is not shown here.`);
  if (typeof wan.mtu_size !== "number") return missing("wan.mtu_size");
  const isStatic = type === "static_ip";
  if (!isStatic && typeof wan.enable_auto_dns !== "boolean") return missing("wan.enable_auto_dns");
  const autoDns = isStatic ? false : wan.enable_auto_dns === true;
  const ip = wan.ip_info;
  if (isStatic && (!ip?.ip || !ip.mask || !ip.gateway)) return missing("wan.ip_info");
  return {
    settings: {
      connectionType: type,
      ip: isStatic ? (ip?.ip ?? "") : "",
      mask: isStatic ? (ip?.mask ?? "") : "",
      gateway: isStatic ? (ip?.gateway ?? "") : "",
      autoDns,
      dns1: autoDns ? "" : (ip?.dns1 ?? ""),
      dns2: autoDns ? "" : (ip?.dns2 ?? ""),
      mtu: wan.mtu_size,
      username: type === "pppoe" ? (wan.user_info?.username ?? "") : "",
    },
    note: null,
  };
}

export const pingBody = (ignorePing: boolean): WriteBody => ({
  operation: "set",
  params: { wan: { enable_ping: ignorePing } },
});

export type Plan =
  | {
      ok: true;
      body: WriteBody;
      // Every leaf of the body: all of them are verified after the write.
      paths: string[];
      // What the Deco must still hold at the leaves when the gate reads it (the
      // values the form was built on). ISP-assigned `ip_info` is left out.
      before: Record<string, unknown>;
      // A path the current read lacks.
      newKeys: boolean;
      // The body that puts the snapshot back, from the gate's own fresh read.
      restore: (snapshot: unknown) => WriteBody;
    }
  | { ok: false; why: string; reason?: "unverified" };

// `ip_info` is a setting only on Static IP or with manual DNS; otherwise the
// Deco fills it from the ISP and it changes on its own.
const ownsIpInfo = (wan: Obj | undefined) =>
  wan?.dial_type === "static_ip" || wan?.enable_auto_dns === false;

// The Ignore Ping restore: the snapshot's own value, one key.
export function restorePing(snapshot: unknown): WriteBody {
  const v = getPath(snapshot, "wan.enable_ping");
  if (typeof v !== "boolean") throw new Error("the snapshot has no enable_ping to restore");
  return pingBody(v);
}

// The restore of a settings write: the same per-type body as the forward write,
// built from the snapshot's values (never partial keys: the handler may replace,
// not merge). `support_mtu_size` only if the snapshot had it; `enable_auto_dns`
// never for Static IP; `ip_info` only when the snapshot owns it, and then with
// its dns1/dns2 (so Manual DNS comes back with its servers). Never user_info.
export function restoreSettings(snapshot: unknown): WriteBody {
  const w = getPath(snapshot, "wan") as Obj | undefined;
  const need = (what: string): never => {
    throw new Error(`the snapshot lacks ${what}, so it cannot be restored`);
  };
  if (!w || typeof w !== "object") return need("wan");
  const dial = w.dial_type;
  if (!(IPV4_TYPES as readonly unknown[]).includes(dial)) return need("a supported dial_type");
  if (typeof w.mtu_size !== "number") return need("mtu_size");
  const wan: Obj = { dial_type: dial };
  if (typeof w.support_mtu_size === "boolean") wan.support_mtu_size = w.support_mtu_size;
  wan.mtu_size = w.mtu_size;
  const ip = (w.ip_info ?? {}) as Obj;
  const dns = () => {
    if (typeof ip.dns1 !== "string") return need("ip_info.dns1");
    return { dns1: ip.dns1, ...(typeof ip.dns2 === "string" && { dns2: ip.dns2 }) };
  };
  if (dial === "static_ip") {
    for (const k of ["ip", "mask", "gateway"]) if (typeof ip[k] !== "string") need(`ip_info.${k}`);
    wan.ip_info = { ip: ip.ip, mask: ip.mask, gateway: ip.gateway, ...dns() };
  } else {
    if (typeof w.enable_auto_dns !== "boolean") return need("enable_auto_dns");
    wan.enable_auto_dns = w.enable_auto_dns;
    if (w.enable_auto_dns === false) wan.ip_info = dns();
  }
  const body: WriteBody = { operation: "set", params: { wan } };
  const cls = classifyIpv4Params(body.params);
  if (cls.kind === "refused") throw new Error(`the restore body is refused: ${cls.why}`);
  return body;
}

// The body for a change made in the form: the app's per-type body (support_mtu_size
// echoed only when the read has it). The connection type and the PPPoE account are
// never changed here: both are refused with the reason.
// `writeBack` (live scripts only) sends the current values again: no change is not a refusal.
export function planSettings(
  next: Ipv4Settings,
  read: Ipv4Read,
  opts: { writeBack?: boolean } = {},
): Plan {
  const no = (why: string, reason?: "unverified"): Plan => ({ ok: false, why, reason });
  const was = settingsFromRead(read).settings;
  const wan0 = read.wan;
  if (!was || !wan0) return no("The current settings cannot be read, so nothing can be changed");
  if (next.password !== "") {
    return no(
      "Changing the PPPoE password is not supported yet: the old one is never read back, so the change could not be undone automatically. Change it in the Deco app.",
    );
  }
  if (next.connectionType !== was.connectionType) {
    return no(
      "Changing the connection type is not supported yet: the old type's settings could not be restored automatically. Use the Deco app.",
    );
  }
  // An MTU change has never run on any Deco (the DNS and PPPoE shapes have): refused here with
  // the reason, and again by the gate's state check, which sees the fresh read.
  if (next.mtu !== was.mtu && IPV4_SHAPE_GRADES.mtu !== "m4-verified") {
    return no(
      `${NOT_VERIFIED_HINT}: MTU Size cannot be changed from the panel yet. Use the Deco app.`,
      "unverified",
    );
  }
  const t = next.connectionType;
  if (t === "pppoe" && next.username !== was.username.trim()) {
    return no(
      "Changing the PPPoE username is not supported yet: it could not be undone automatically. Change it in the Deco app.",
    );
  }
  const wan: Obj = { dial_type: t };
  if (typeof wan0.support_mtu_size === "boolean") wan.support_mtu_size = wan0.support_mtu_size;
  const dns = { dns1: next.dns1, dns2: next.dns2 };
  if (t === "static_ip") {
    wan.ip_info = { ip: next.ip, mask: next.mask, gateway: next.gateway, ...dns };
    wan.mtu_size = next.mtu;
  } else {
    wan.enable_auto_dns = next.autoDns;
    wan.mtu_size = next.mtu;
    if (!next.autoDns) wan.ip_info = dns;
  }
  const body: WriteBody = { operation: "set", params: { wan } };
  const cls = classifyIpv4Params(body.params);
  if (cls.kind === "refused") return no(cls.why);
  const current = { wan: wan0 };
  const own = ownsIpInfo(wan0 as Obj);
  const paths = leafPaths(body.params);
  const before: Record<string, unknown> = {};
  for (const p of paths) {
    const v = getPath(current, p);
    if (v !== undefined && (own || !p.startsWith("wan.ip_info."))) before[p] = v;
  }
  if (
    !opts.writeBack &&
    paths.every((p) => sameValue(getPath(current, p), getPath(body.params, p)))
  ) {
    return no("Nothing changed");
  }
  return {
    ok: true,
    body,
    paths,
    before,
    newKeys: paths.some((p) => getPath(current, p) === undefined),
    restore: restoreSettings,
  };
}
