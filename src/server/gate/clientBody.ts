// The body checks of the client writes (docs/protocol/clients.md sections 2 and 9-13). Each
// body is one whole template; anything else is refused. One opcode (0x4013) carries several
// settings, so each shape has its own grade. Pure.

import {
  PIN_CONFIRM,
  PRIORITY_OFF_FIRST,
  PRIORITY_RESTORED_SHORT,
  PRIORITY_TESTED_SECONDS,
  REMOVE_ALL_CONFIRM,
} from "../../shared/schemas/clients.ts";
import type { Grade } from "../deco/registry.ts";
import { sameValue } from "./verify.ts";

// "link" is Specified Connection as tried: Auto and Auto, or a pin of both the Deco and the band
// the client uses now. "linkOther" is every other pin. "priority" is High Priority as tried: on for
// one hour, or off; "priorityOther" is every other time.
export type ClientShape =
  | "rename"
  | "type"
  | "mesh"
  | "isolation"
  | "link"
  | "linkOther"
  | "priority"
  | "priorityOther";
// Promote only with the evidence in docs/capabilities.md.
export const CLIENT_SHAPE_GRADES: Readonly<Record<ClientShape, Grade>> = {
  rename: "m4-verified", // jobs 17-18
  type: "inferred",
  mesh: "m4-verified", // jobs 105-107
  isolation: "m4-verified", // jobs 117-118, with the Device Isolation switch on
  link: "m4-verified", // jobs 108-110
  linkOther: "inferred",
  priority: "m4-verified", // jobs 126-127
  priorityOther: "inferred",
};

// CLIENT_LIST_REMOVE is graded by how many entries it names, so a verified single removal
// never enables Clear All.
export type RemoveShape = "one" | "many";
export const CLIENT_REMOVE_GRADES: Readonly<Record<RemoveShape, Grade>> = {
  one: "inferred",
  many: "inferred",
};

// The job error of a read-back that lost the key (or the entry): nothing is restored on it.
export const COULD_NOT_VERIFY = "could not verify";
// Leads the note on a removal whose devices all came back: no evidence that it works.
export const REMOVE_UNPROVEN = "unproven: ";

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => v !== null && typeof v === "object" && !Array.isArray(v);
const keys = (o: Obj) => Object.keys(o).toSorted().join();
const isText = (v: unknown): v is string => typeof v === "string" && v !== "";

const RENAME_KEYS = [
  "mac",
  "name",
  "user_set_name_type",
  "client_type",
  "enable_priority",
  "remain_time",
  "space_id",
];
const ISOLATION_KEYS =
  "enable_isolation,enable_priority,mac,remain_time,space_id,user_set_name_type";
const PRIORITY_KEYS = "client_type,enable_priority,mac,remain_time,space_id,user_set_name_type";
// The app's longest choice (4 hours); -1 is Always.
const PRIORITY_MAX_SECONDS = 14_400;
// The shape of a priority body: only the two times sent live are tried.
export const priorityShape = (on: boolean, seconds: unknown): "priority" | "priorityOther" =>
  seconds === (on ? PRIORITY_TESTED_SECONDS : -1) ? "priority" : "priorityOther";
const priorityTimeOk = (on: boolean, t: unknown) =>
  Number.isInteger(t) &&
  (on
    ? t === -1 || ((t as number) > 0 && (t as number) <= PRIORITY_MAX_SECONDS)
    : (t as number) >= -1);
const MESH_KEYS =
  "client_mesh,client_type,enable_priority,mac,name,owner_id,remain_time,space_id,user_set_name_type";
// The whole entry the app holds (section 10). `wire_type`, `access_host` and the other keys of the
// read are not in the app's data model and are never sent.
export const LINK_ENTRY_KEYS = [
  "mac",
  "name",
  "client_type",
  "ip",
  "online",
  "interface",
  "owner_id",
  "space_id",
  "enable_priority",
  "remain_time",
  "enable_isolation",
  "client_mesh",
  "linked_device_info",
] as const;
// Read live, so an echo of them may be a moment old.
const VOLATILE = new Set(["ip", "online", "linked_device_info"]);
export const LINK_BANDS = ["band2_4", "band5"] as const;

export type LinkPriority = {
  band_auto: boolean;
  band?: string[];
  device_auto: boolean;
  device_id?: string;
};

function linkProblem(v: unknown): string | null {
  if (!isObj(v) || typeof v.band_auto !== "boolean" || typeof v.device_auto !== "boolean") {
    return "link_priority needs band_auto and device_auto";
  }
  const want = [
    "band_auto",
    "device_auto",
    ...(v.band_auto ? [] : ["band"]),
    ...(v.device_auto ? [] : ["device_id"]),
  ];
  if (keys(v) !== want.toSorted().join()) return "band and device_id go with their auto flag only";
  if (!v.band_auto) {
    const b = v.band;
    if (!Array.isArray(b) || b.length !== 1 || !(LINK_BANDS as readonly unknown[]).includes(b[0])) {
      return "band takes one of band2_4, band5";
    }
  }
  return v.device_auto || isText(v.device_id) ? null : "no device_id";
}

export const isPin = (p: LinkPriority) => !(p.band_auto && p.device_auto);

type Classified =
  | { kind: "ok"; shapes: ClientShape[]; entry: Obj }
  | { kind: "refused"; why: string };

// The body alone: "rename" and "type" share their keys, so only the fresh read tells them apart.
export function classifyClient(params: unknown): Classified {
  const refused = (why: string) => ({ kind: "refused" as const, why });
  if (!isObj(params) || keys(params) !== "client_list")
    return refused("only {client_list} is sent");
  const list = params.client_list;
  if (!Array.isArray(list) || list.length !== 1 || !isObj(list[0])) {
    return refused("client_list holds one entry");
  }
  const e = list[0];
  if (!isText(e.mac)) return refused("no mac");
  const ok = (...shapes: ClientShape[]) => ({ kind: "ok" as const, shapes, entry: e });
  if (e.user_set_name_type === true) {
    return typeof e.name === "string" && Object.keys(e).every((k) => RENAME_KEYS.includes(k))
      ? ok("rename", "type")
      : refused("unknown keys for a rename or type change");
  }
  if (e.user_set_name_type !== false) return refused("user_set_name_type must be a boolean");
  if ("link_priority" in e) {
    const allowed = [...LINK_ENTRY_KEYS, "link_priority", "user_set_name_type"] as string[];
    if (!Object.keys(e).every((k) => allowed.includes(k))) {
      return refused("unknown keys for Specified Connection");
    }
    const why = linkProblem(e.link_priority);
    if (why) return refused(why);
    // Whether a pin of both is the one the client uses now takes the fresh read.
    const p = e.link_priority as LinkPriority;
    if (!isPin(p)) return ok("link");
    return p.band_auto || p.device_auto ? ok("linkOther") : ok("link", "linkOther");
  }
  if (keys(e) === ISOLATION_KEYS && typeof e.enable_isolation === "boolean") return ok("isolation");
  if (keys(e) === MESH_KEYS && typeof e.client_mesh === "boolean") return ok("mesh");
  if (keys(e) === PRIORITY_KEYS && typeof e.enable_priority === "boolean") {
    return priorityTimeOk(e.enable_priority, e.remain_time)
      ? ok(priorityShape(e.enable_priority, e.remain_time))
      : refused("remain_time is -1 (always) or up to 4 hours in seconds");
  }
  return refused("not one of the app's client entry shapes");
}

export type NodeState = { device_id?: string; group_status?: string };
export type BandState = { band2_4?: Obj; band5_1?: Obj };
const bandOn = (wireless: unknown, band: string) => {
  const b = (wireless as BandState | undefined)?.[band === "band5" ? "band5_1" : "band2_4"];
  return isObj(b?.host) && b.host.enable === true;
};

const isLinkShape = (s: ClientShape | undefined) => s === "link" || s === "linkOther";

// The Deco and band a connected client uses now, from its 0x4012 entry; null when not reported.
export function usedNow(
  entry: unknown,
): { node: string; band: (typeof LINK_BANDS)[number] } | null {
  if (!isObj(entry) || entry.online !== true || !isObj(entry.linked_device_info)) return null;
  const { device_id: node, connection_type: bands } = entry.linked_device_info;
  if (!isText(node) || !Array.isArray(bands) || bands.length !== 1) return null;
  const band = LINK_BANDS.find((b) => b === bands[0]);
  return band ? { node, band } : null;
}

// Whether a link_priority is one that was tried on this client: Auto, or both where it is now.
export function linkTried(p: LinkPriority, entry: unknown): boolean {
  if (!isPin(p)) return true;
  const at = usedNow(entry);
  return (
    !p.band_auto && !p.device_auto && at?.node === p.device_id && at?.band === (p.band ?? [])[0]
  );
}

// The body against the Deco's fresh reads: only the one setting may differ from what the Deco
// holds, and a pin needs a connected Deco and a band that is on.
export function checkClientState(
  params: unknown,
  reads: {
    clients: unknown;
    devices?: unknown;
    wireless?: unknown;
    bandwidth?: unknown;
    isolation?: unknown;
  },
): { ok: true; shape: ClientShape } | { ok: false; why: string } {
  const no = (why: string) => ({ ok: false as const, why });
  const cls = classifyClient(params);
  if (cls.kind === "refused") return no(cls.why);
  const sent = cls.entry;
  const list = (reads.clients as { client_list?: Obj[] } | undefined)?.client_list;
  const now = list?.find((c) => c.mac === sent.mac);
  if (!now) return no("the client is not in the Deco's list");
  const stale = Object.keys(sent).filter(
    (k) => k !== "user_set_name_type" && !sameValue(sent[k], now[k]),
  );
  if (cls.shapes[0] === "rename") {
    const changed = stale.filter((k) => k === "name" || k === "client_type");
    if (changed.length > 1 || stale.length > changed.length) {
      return no(`the entry differs from the Deco's read (${stale.join(", ")})`);
    }
    // A rename echoes the priority and its time too.
    if (now.enable_priority === true) return no(PRIORITY_OFF_FIRST);
    return { ok: true, shape: changed[0] === "client_type" ? "type" : "rename" };
  }
  const shape = isLinkShape(cls.shapes[0]) ? "link" : cls.shapes[0]!;
  if (shape === "priority" || shape === "priorityOther") {
    const changes = ["enable_priority", "remain_time"];
    if (now.enable_priority === undefined)
      return no("the Deco reports no priority for this client");
    const other = stale.filter((k) => !changes.includes(k));
    if (other.length > 0) return no(`the entry differs from the Deco's read (${other.join(", ")})`);
    // Turning it off can only free bandwidth: no prerequisite.
    if (sent.enable_priority !== true) return { ok: true, shape };
    const qos = reads.bandwidth as Obj | undefined;
    if (qos?.has_set_bandwidth !== true || qos.enable !== true) {
      return no("QoS is off or has no bandwidth set");
    }
    const max = (reads.clients as { priority_count_max?: number }).priority_count_max;
    const others = list!.filter((c) => c.mac !== sent.mac && c.enable_priority === true);
    return max !== undefined && others.length >= max
      ? no(`${max} devices already have priority`)
      : { ok: true, shape };
  }
  const target = { mesh: "client_mesh", isolation: "enable_isolation", link: "link_priority" }[
    shape as "mesh" | "isolation" | "link"
  ];
  // Their bodies echo the priority and its time, which was never sent live with priority on.
  if (now.enable_priority === true) return no(PRIORITY_OFF_FIRST);
  if (now[target] === undefined) return no(`the Deco reports no ${target} for this client`);
  const other = stale.filter((k) => k !== target && !(shape === "link" && VOLATILE.has(k)));
  if (other.length > 0) return no(`the entry differs from the Deco's read (${other.join(", ")})`);
  if (shape === "isolation") {
    // With the switch off the Deco acknowledges the flag and ignores it (job 104).
    if ((reads.isolation as Obj | undefined)?.enable !== true) {
      return no("Device Isolation is off");
    }
    if (sent.enable_isolation === true && now.online !== true) return no("it is not online");
  }
  if (shape === "link") {
    const dropped = LINK_ENTRY_KEYS.filter((k) => now[k] !== undefined && sent[k] === undefined);
    if (dropped.length > 0) return no(`the entry leaves out ${dropped.join(", ")}`);
    const pin = sent.link_priority as LinkPriority;
    if (!pin.device_auto) {
      const nodes = (reads.devices as { device_list?: NodeState[] } | undefined)?.device_list;
      const node = nodes?.find((n) => n.device_id === pin.device_id);
      if (node?.group_status !== "connected") return no("that Deco is not connected");
    }
    if (!pin.band_auto && !bandOn(reads.wireless, pin.band![0]!)) return no("that band is off");
    if (!linkTried(pin, now)) return { ok: true, shape: "linkOther" };
  }
  return { ok: true, shape };
}

// An undo is checked against no state of its own, so these two look at what it would do.
const restoreEntry = (params: unknown) => {
  const cls = classifyClient(params);
  return cls.kind === "ok" ? { entry: cls.entry, shape: cls.shapes[0]! } : null;
};
const listed = (read: unknown, mac: unknown) =>
  (read as { client_list?: Obj[] } | undefined)?.client_list?.find((c) => c.mac === mac);

export const PRIORITY_ON_MEANWHILE = `High Priority was turned on meanwhile, so the change was not undone. ${PRIORITY_OFF_FIRST}`;

// Another setting's undo would switch off a priority turned on since the write.
export function undoDropsPriority(restore: unknown, current: unknown): boolean {
  const r = restoreEntry(restore);
  return (
    r !== null &&
    !r.shape.startsWith("priority") &&
    r.entry.enable_priority === false &&
    listed(current, r.entry.mac)?.enable_priority === true
  );
}

// A priority undo that could not give the earlier time back.
export function priorityRestoreNote(restore: unknown, snapshot: unknown): string | null {
  const r = restoreEntry(restore);
  return r?.shape === "priority" &&
    r.entry.enable_priority === true &&
    listed(snapshot, r.entry.mac)?.remain_time !== PRIORITY_TESTED_SECONDS
    ? PRIORITY_RESTORED_SHORT
    : null;
}

export function isolationProblem(params: unknown): string | null {
  return isObj(params) && keys(params) === "enable" && typeof params.enable === "boolean"
    ? null
    : "only {enable} is sent";
}

// Turning Device Isolation on has only been tried with an empty list (job 116): a device already on
// it would be isolated at once. An entry without the flag counts as unknown.
export function isolationListProblem(clients: unknown): string | null {
  const list = (clients as { client_list?: Obj[] } | undefined)?.client_list;
  return list?.every((c) => c.enable_isolation === false)
    ? null
    : "a device is on the isolation list, or the Deco does not say";
}

// CLIENT_LIST_REMOVE: {client_list:[{mac}]}, distinct MACs.
export function removeProblem(params: unknown): string | null {
  if (!isObj(params) || keys(params) !== "client_list") return "only {client_list} is sent";
  const list = params.client_list;
  const ok =
    Array.isArray(list) &&
    list.length > 0 &&
    list.every((e) => isObj(e) && keys(e) === "mac" && isText(e.mac)) &&
    new Set(list.map((e) => (e as Obj).mac)).size === list.length;
  return ok ? null : "client_list must hold distinct {mac} entries";
}

export const removeTargets = (params: unknown): string[] =>
  (params as { client_list: { mac: string }[] }).client_list.map((e) => e.mac);

export const removeShape = (params: unknown): RemoveShape =>
  removeTargets(params).length > 1 ? "many" : "one";

// Keys a Specified Connection read may lose when the device goes offline: not a change.
const LINK_MAY_VANISH = new Set([
  "enable_isolation",
  "client_mesh",
  "enable_priority",
  "space_id",
  "owner_id",
  "client_type",
  "interface",
  "remain_time",
]);

// Whether the key at `path` may be absent from the read-back of this write. Only for Specified
// Connection, only while the client's entry is still listed; a missing link_priority counts as
// Auto when Auto is what was sent.
export function absentIsFine(params: unknown, current: unknown, path: string): boolean {
  const cls = classifyClient(params);
  if (cls.kind !== "ok" || !isLinkShape(cls.shapes[0])) return false;
  const list = (current as { client_list?: Obj[] } | undefined)?.client_list;
  const now = list?.find((c) => c.mac === cls.entry.mac);
  const key = path.slice(path.lastIndexOf(".") + 1);
  if (!now || now[key] !== undefined) return false;
  if (key === "link_priority") return !isPin(cls.entry.link_priority as LinkPriority);
  return LINK_MAY_VANISH.has(key);
}

// Against the Deco's fresh reads: only offline clients that are neither blocked nor reserved.
export function removeStateProblem(
  macs: readonly string[],
  reads: { clients: unknown; blocked: unknown; reserved: unknown },
): string | null {
  const clients = (reads.clients as { client_list?: Obj[] } | undefined)?.client_list ?? [];
  const macsOf = (v: unknown, key: string) =>
    new Set(((v as Record<string, Obj[] | undefined> | undefined)?.[key] ?? []).map((e) => e.mac));
  const blocked = macsOf(reads.blocked, "client_list");
  const reserved = macsOf(reads.reserved, "reservation_list");
  for (const mac of macs) {
    const c = clients.find((x) => x.mac === mac);
    if (!c) return "a device is no longer in the Deco's list";
    if (c.online !== false) return "a device is online (or its state is unknown)";
    if (blocked.has(mac)) return "a device is in the block list";
    if (reserved.has(mac)) return "a device has a reserved address";
  }
  return null;
}

// The typed word a body needs on top of the registry's: a pin, and removing several at once.
export function clientWord(write: string, params: unknown): string | null {
  if (write === "CLIENT_LIST_REMOVE") {
    return removeTargets(params).length > 1 ? REMOVE_ALL_CONFIRM : null;
  }
  if (write !== "CLIENT_LIST_SET") return null;
  const cls = classifyClient(params);
  return cls.kind === "ok" &&
    isLinkShape(cls.shapes[0]) &&
    isPin(cls.entry.link_priority as LinkPriority)
    ? PIN_CONFIRM
    : null;
}

// A priority that is on with no time left has run out: an undo sends it, and expects it, as off.
export const priorityLapsed = (entry: unknown): boolean =>
  isObj(entry) && entry.enable_priority === true && entry.remain_time === 0;
