// The MAC Clone, WAN Port and IPTV/VLAN write bodies and the bodies that put
// the snapshot back, in one place. Pure. Body source: docs/protocol/wan.md
// sections 2-4 (app-derived (3.10.795), never run on any Deco). Each restore
// is built from the gate's own fresh snapshot and re-checked by the gate's
// classifier, so a body that could not be sent is refused before the write.

import {
  macCloneProblem,
  normalizeMac,
  type MacCloneSettings,
} from "../../../shared/schemas/macClone.ts";
import type { WriteBody } from "../../deco/port.ts";
import {
  classifyMacCloneParams,
  classifyVlanParams,
  classifyWanPortParams,
} from "../../gate/wanAdvancedBody.ts";
import { getPath } from "../../gate/verify.ts";

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => v !== null && typeof v === "object" && !Array.isArray(v);
const envelope = (params: Obj): WriteBody => ({ operation: "set", params });

function checked(body: WriteBody, cls: { kind: string; why?: string }): WriteBody {
  if (cls.kind === "refused") throw new Error(`the restore body is refused: ${cls.why}`);
  return body;
}

// --- MAC Clone 0x4227 ---

export type MacRead = { enable: boolean; clone_mode?: string; mac?: string };

// Off, or on with a typed or picked MAC. Null = refused, with the reason.
export function macCloneBody(s: MacCloneSettings): { body: WriteBody } | { why: string } {
  if (!s.enable) return { body: envelope({ enable: false }) };
  const mac = normalizeMac(s.mac);
  const why = macCloneProblem(mac);
  if (why) return { why };
  return { body: envelope({ enable: true, clone_mode: s.cloneMode, mac }) };
}

// The leaves verified after the write: `enable`, and the mode and MAC when
// the Deco's read reports them (wan.md section 2: "if the read returns them").
export function macClonePaths(s: MacCloneSettings, read: MacRead): string[] {
  const reports = typeof read.mac === "string" || typeof read.clone_mode === "string";
  return s.enable && reports ? ["enable", "clone_mode", "mac"] : ["enable"];
}

// The snapshot's state: off -> {enable:false}; on -> its mode and MAC, or no
// restore (the write is refused before it is sent).
export function restoreMacClone(snapshot: unknown): WriteBody {
  const enable = getPath(snapshot, "enable");
  if (enable === false) {
    return checked(envelope({ enable: false }), classifyMacCloneParams({ enable: false }));
  }
  const mode = getPath(snapshot, "clone_mode");
  const mac = getPath(snapshot, "mac");
  if (enable !== true || typeof mode !== "string" || typeof mac !== "string") {
    throw new Error(
      "the snapshot has no clone_mode and mac to restore, so MAC Clone is not changed",
    );
  }
  const params = { enable: true, clone_mode: mode, mac: normalizeMac(mac) };
  return checked(envelope(params), classifyMacCloneParams(params));
}

// --- WAN Port 0x4243 ---

export const wanPortBody = (mode: "auto" | "fixed", port?: number): WriteBody =>
  envelope(mode === "auto" ? { type: "auto" } : { type: "fixed", fixed_wan_port: port });

export function wanPortPaths(mode: "auto" | "fixed"): string[] {
  return mode === "auto" ? ["type"] : ["type", "fixed_wan_port"];
}

// The snapshot's mode. A fixed port that is not the linked one is never sent
// back (the gate refuses it), so such a write has no restore and is refused up front.
export function restoreWanPort(snapshot: unknown): WriteBody {
  const type = getPath(snapshot, "type");
  if (type === "auto") return checked(wanPortBody("auto"), classifyWanPortParams({ type: "auto" }));
  const fixed = getPath(snapshot, "fixed_wan_port");
  const linked = getPath(snapshot, "linked_port");
  if (type !== "fixed" || typeof fixed !== "number" || fixed !== linked) {
    throw new Error(
      "the snapshot's WAN port setting is not auto or the linked port, so it cannot be restored safely",
    );
  }
  const body = wanPortBody("fixed", fixed);
  return checked(body, classifyWanPortParams(body.params));
}

// --- IPTV/VLAN 0x420E ---

// The app's own off body (VlanWithIPTVSettingFragment.q3, wan.md 4.2): the toggles off,
// `iptv_port` not carried. `support_tag_802_1q` is the read's own.
export function vlanOffBody(read: unknown): WriteBody | null {
  const support = getPath(read, "vlan.support_tag_802_1q");
  if (typeof support !== "boolean") return null;
  return envelope({ vlan: { enable: false, iptv_enable: false, support_tag_802_1q: support } });
}

// The leaves verified after the off write: the two switches, and `iptv_port` (the app's off
// body does not carry it, and the panel cannot put a lost map back, so a loss fails the job).
export function vlanOffPaths(read: unknown): string[] {
  return [
    "vlan.enable",
    "vlan.iptv_enable",
    ...(getPath(read, "vlan.iptv_port") === undefined ? [] : ["vlan.iptv_port"]),
  ];
}

// The restore of an IPTV/VLAN write: the app's own off body, from a snapshot that was off.
// A snapshot with Internet VLAN or IPTV on is refused (so is the forward write that would
// need it): putting it back needs `id`, `priority` and the base64 `isp_name`/`iptv_isp_name`,
// and how this firmware encodes those is not settled until an "on" read is recorded.
// The off body does not carry `iptv_port`, so nothing here can bring a dropped port map
// back: the forward write verifies it is unchanged (a loss fails the job and stops writes).
export function restoreVlan(snapshot: unknown): WriteBody {
  const vlan = getPath(snapshot, "vlan");
  if (!isObj(vlan)) throw new Error("the snapshot has no vlan object to restore");
  if (vlan.enable !== false || vlan.iptv_enable !== false) {
    throw new Error(
      "IPTV/VLAN is on in the snapshot: it cannot be restored until an on-read settles the name encoding, so this write is refused",
    );
  }
  const body = vlanOffBody(snapshot);
  if (!body) throw new Error("the snapshot has no support_tag_802_1q to restore");
  return checked(body, classifyVlanParams(body.params));
}
