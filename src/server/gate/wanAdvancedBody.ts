// The bodies of the three Advanced writes under Internet Connection, checked by
// the gate as whole templates (docs/protocol/wan.md sections 2-4). Every shape
// is app-derived (3.10.795) and has never run on any Deco, so each is graded
// below m4-verified; promote one only with the evidence written in
// docs/capabilities.md. Pure.
//   MAC_CLONE_SET 0x4227   off {enable:false}
//                          on  {enable:true, clone_mode:custom|connected_device, mac:"AA-BB-CC-DD-EE-FF"}
//   FIXED_WAN_PORT_SET 0x4243  {type:"auto"} | {type:"fixed", fixed_wan_port:<int>}
//                          (and, against the Deco's own read, only its linked port)
//   VLAN_SET 0x420E        {vlan:{enable:false, iptv_enable:false, support_tag_802_1q}}  (the app's off body,
//                          the only body: it is also the restore, from an "off" snapshot)
// IPTV_SET 0x4225 is not a registry write at all: the M4's app never sends it.

import { MAC_CLONE_MODES, macCloneProblem } from "../../shared/schemas/macClone.ts";
import type { Grade } from "../deco/registry.ts";

export type AdvancedShape = "mac-off" | "mac-on" | "port-auto" | "port-fixed" | "vlan-off";
export const ADVANCED_SHAPE_GRADES: Readonly<Record<AdvancedShape, Grade>> = {
  "mac-off": "inferred",
  "mac-on": "inferred",
  "port-auto": "inferred",
  "port-fixed": "inferred",
  "vlan-off": "inferred",
};

export type AdvancedClass =
  | { kind: "ok"; shapes: AdvancedShape[] }
  | { kind: "refused"; why: string };

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => v !== null && typeof v === "object" && !Array.isArray(v);
const refused = (why: string): AdvancedClass => ({ kind: "refused", why });
const exactly = (o: Obj, keys: readonly string[]) =>
  Object.keys(o).length === keys.length && keys.every((k) => Object.hasOwn(o, k));

export function classifyMacCloneParams(params: unknown): AdvancedClass {
  if (!isObj(params)) return refused("the body is not an object");
  if (exactly(params, ["enable"])) {
    return params.enable === false
      ? { kind: "ok", shapes: ["mac-off"] }
      : refused("{enable} alone may only switch MAC Clone off");
  }
  if (!exactly(params, ["enable", "clone_mode", "mac"]) || params.enable !== true) {
    return refused("only {enable:false} or {enable:true, clone_mode, mac} may be sent");
  }
  if (!(MAC_CLONE_MODES as readonly unknown[]).includes(params.clone_mode)) {
    return refused("clone_mode is custom or connected_device");
  }
  const bad = typeof params.mac === "string" ? macCloneProblem(params.mac) : "mac is not text";
  return bad ? refused(`mac refused: ${bad}`) : { kind: "ok", shapes: ["mac-on"] };
}

export function classifyWanPortParams(params: unknown): AdvancedClass {
  if (!isObj(params)) return refused("the body is not an object");
  if (exactly(params, ["type"]) && params.type === "auto") {
    return { kind: "ok", shapes: ["port-auto"] };
  }
  if (
    exactly(params, ["type", "fixed_wan_port"]) &&
    params.type === "fixed" &&
    typeof params.fixed_wan_port === "number" &&
    Number.isInteger(params.fixed_wan_port) &&
    params.fixed_wan_port >= 0
  ) {
    return { kind: "ok", shapes: ["port-fixed"] };
  }
  return refused('only {type:"auto"} or {type:"fixed", fixed_wan_port:<port>} may be sent');
}

// The Deco's own read decides the port: only the linked one is ever fixed.
export function checkWanPortState(
  params: unknown,
  read: unknown,
): { ok: true } | { ok: false; why: string } {
  const cls = classifyWanPortParams(params);
  if (cls.kind === "refused") return { ok: false, why: cls.why };
  const body = params as Obj;
  if (body.type !== "fixed") return { ok: true };
  const linked = isObj(read) ? read.linked_port : undefined;
  if (typeof linked !== "number" || !Number.isInteger(linked) || linked < 0) {
    return { ok: false, why: "the Deco reports no linked WAN port, so no port is pinned" };
  }
  if (body.fixed_wan_port !== linked) {
    return {
      ok: false,
      why: `port ${String(body.fixed_wan_port)} is not the linked WAN port (${linked}): only the linked port may be fixed`,
    };
  }
  return { ok: true };
}

// Only the app's own off body (docs/protocol/wan.md section 4.2). No "on" body and no
// clone of the read: how the name fields (`isp_name`, `iptv_isp_name`) are encoded on
// this firmware is not settled, so nothing that carries them is sent.
export function classifyVlanParams(params: unknown): AdvancedClass {
  if (!isObj(params) || Object.keys(params).length !== 1 || !isObj(params.vlan)) {
    return refused("only a {vlan: {...}} body may be sent");
  }
  const vlan = params.vlan;
  if (
    exactly(vlan, ["enable", "iptv_enable", "support_tag_802_1q"]) &&
    vlan.enable === false &&
    vlan.iptv_enable === false &&
    typeof vlan.support_tag_802_1q === "boolean"
  ) {
    return { kind: "ok", shapes: ["vlan-off"] };
  }
  return refused(
    "only the off body {enable:false, iptv_enable:false, support_tag_802_1q} may be sent",
  );
}
