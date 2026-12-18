// The per-shape grade of the opcodes whose entry grade covers several body
// shapes. The write gate checks it (policy.ts, jobs.ts) and the port checks it
// again, so promoting an entry grade alone can never let an unverified shape
// through. Pure; it reads the body only.

import { classifyIpv4Params, IPV4_SHAPE_GRADES } from "./ipv4Body.ts";
import { weakIpv6Shapes } from "./ipv6Body.ts";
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
  if (name === "IPV4_SET") {
    const cls = classifyIpv4Params(params);
    if (cls.kind === "refused") return `${name} body refused: ${cls.why}`;
    return weak(cls.shapes.filter((x) => IPV4_SHAPE_GRADES[x] !== "m4-verified"));
  }
  if (name === "WIRELESS_SET") {
    const cls = classifyWirelessParams(params);
    if (cls.kind === "refused") return `${name} body refused: ${cls.why}`;
    return cls.kind === "guest"
      ? weak(cls.shapes.filter((x) => WIRELESS_SHAPE_GRADES[x] !== "m4-verified"))
      : null;
  }
  if (name === "IPV6_SET") return weak(weakIpv6Shapes(params));
  return null;
}
