// The per-shape grade of the opcodes whose entry grade covers several body
// shapes. The write gate checks it (policy.ts, jobs.ts) and the port checks it
// again, so promoting an entry grade alone can never let an unverified shape
// through. Pure; it reads the body only.

import {
  CLIENT_REMOVE_GRADES,
  CLIENT_SHAPE_GRADES,
  classifyClient,
  removeProblem,
  removeShape,
} from "./clientBody.ts";
import { classifyIpv4Params, weakIpv4Shapes } from "./ipv4Body.ts";
import { weakIpv6Shapes } from "./ipv6Body.ts";
import { SCHEDULE_SHAPE_GRADES, classifySchedule, possibleScheduleShapes } from "./nodeBody.ts";
import {
  ADVANCED_SHAPE_GRADES,
  classifyMacCloneParams,
  classifyVlanParams,
  classifyWanPortParams,
} from "./wanAdvancedBody.ts";
import { classifyWirelessParams, WIRELESS_SHAPE_GRADES } from "./wirelessBody.ts";

// Why the body's shapes are below m4-verified (or the body is refused), or null
// when every shape is verified or the opcode has no per-shape grade.
export function weakShapeProblem(name: string, params: unknown): string | null {
  const advanced =
    name === "MAC_CLONE_SET"
      ? classifyMacCloneParams(params)
      : name === "FIXED_WAN_PORT_SET"
        ? classifyWanPortParams(params)
        : name === "VLAN_SET"
          ? classifyVlanParams(params)
          : undefined;
  const weak = (shapes: string[]) =>
    shapes.length > 0 ? `${name} shape ${shapes.join(", ")} is below m4-verified` : null;
  if (advanced) {
    if (advanced.kind === "refused") return `${name} body refused: ${advanced.why}`;
    return weak(advanced.shapes.filter((x) => ADVANCED_SHAPE_GRADES[x] !== "m4-verified"));
  }
  if (name === "CLIENT_LIST_SET") {
    const cls = classifyClient(params);
    if (cls.kind === "refused") return `${name} body refused: ${cls.why}`;
    // A rename and a type change share their keys, so the body alone passes while either is
    // verified. The gate's fresh-read check (checkClientState, jobs.ts) is what separates them.
    return weak(cls.shapes.some((x) => CLIENT_SHAPE_GRADES[x] === "m4-verified") ? [] : cls.shapes);
  }
  if (name === "CLIENT_LIST_REMOVE") {
    const why = removeProblem(params);
    if (why) return `${name} body refused: ${why}`;
    const shape = removeShape(params);
    return weak(CLIENT_REMOVE_GRADES[shape] === "m4-verified" ? [] : [shape]);
  }
  if (name === "IPV4_SET") {
    const cls = classifyIpv4Params(params);
    if (cls.kind === "refused") return `${name} body refused: ${cls.why}`;
    return weak(weakIpv4Shapes(cls.shapes));
  }
  if (name === "WIRELESS_SET") {
    const cls = classifyWirelessParams(params);
    if (cls.kind === "refused") return `${name} body refused: ${cls.why}`;
    return cls.kind === "guest"
      ? weak(cls.shapes.filter((x) => WIRELESS_SHAPE_GRADES[x] !== "m4-verified"))
      : null;
  }
  if (name === "REBOOT_SCHEDULE_SET") {
    const cls = classifySchedule(params);
    if (cls.kind === "refused") return `${name} body refused: ${cls.why}`;
    // A write-back cannot be told from the body alone; the gate checks it against the read.
    const ok = possibleScheduleShapes(cls.shape).some(
      (s) => SCHEDULE_SHAPE_GRADES[s] === "m4-verified",
    );
    return weak(ok ? [] : [cls.shape]);
  }
  if (name === "IPV6_SET") return weak(weakIpv6Shapes(params));
  return null;
}
