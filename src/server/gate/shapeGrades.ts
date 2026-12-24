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
import {
  SCHEDULE_SHAPE_GRADES,
  classifySchedule,
  rebootShapeProblem,
  possibleScheduleShapes,
} from "./nodeBody.ts";
import {
  ADVANCED_SHAPE_GRADES,
  classifyMacCloneParams,
  classifyVlanParams,
  classifyWanPortParams,
} from "./wanAdvancedBody.ts";
import { classifyWirelessParams, WIRELESS_SHAPE_GRADES } from "./wirelessBody.ts";
import {
  FIREWALL_PROTOCOL_GRADES,
  firewallAddProblem,
  firewallAddShape,
  firewallModifyProblem,
  firewallRemoveProblem,
} from "./firewallBody.ts";
import { bandwidthProblem, reportSettingProblem } from "./qosBody.ts";
import { ECO_SHAPE_GRADES, ecoProblem, possibleEcoShapes } from "./ecoBody.ts";
import {
  WIFI_SCHEDULE_SHAPE_GRADES,
  possibleScheduleShapesFor,
  wifiScheduleProblem,
} from "./wifiScheduleBody.ts";
import { WPS_SHAPE_GRADES, wpsProblem, wpsShape } from "./wpsBody.ts";

// ECO Mode, the Wi-Fi Schedule, WPS, QoS bandwidth, the report switch and the IPv6 firewall: why the body is refused, or the shapes it could be that
// are below m4-verified (the gate then tells them apart against its fresh read). Undefined for
// any other write.
export function classifyExtra(
  name: string,
  params: unknown,
): { refused: string } | { weak: string[] } | undefined {
  const judge = <S extends string>(
    why: string | null,
    possible: () => S[],
    grades: Readonly<Record<S, string>>,
  ) => {
    if (why) return { refused: why };
    const shapes = possible();
    return { weak: shapes.some((s) => grades[s] === "m4-verified") ? [] : shapes };
  };
  if (name === "ECO_MODE_SETTINGS_SET") {
    return judge(ecoProblem(params), () => possibleEcoShapes(params), ECO_SHAPE_GRADES);
  }
  if (name === "WIFI_SCHEDULE_SETTINGS_SET") {
    return judge(
      wifiScheduleProblem(params),
      () => possibleScheduleShapesFor(params),
      WIFI_SCHEDULE_SHAPE_GRADES,
    );
  }
  if (name === "WPS_SET") {
    return judge(wpsProblem(params), () => [wpsShape(params)], WPS_SHAPE_GRADES);
  }
  // The body alone shows a switch off; on from off takes the gate's fresh read (jobs.ts).
  if (name === "BANDWIDTH_SET") {
    const why = bandwidthProblem(params);
    if (why) return { refused: why };
    return { weak: (params as { enable: boolean }).enable ? [] : ["QoS off"] };
  }
  // One shape: the entry grade covers it, only the template is checked here.
  if (name === "MONTHLY_REPORT_MGR_SET") {
    const why = reportSettingProblem(params);
    return why ? { refused: why } : { weak: [] };
  }
  if (name === "IPV6_FIREWALL_LIST_ADD") {
    return judge(
      firewallAddProblem(params),
      () => [firewallAddShape(params)],
      FIREWALL_PROTOCOL_GRADES,
    );
  }
  if (name === "IPV6_FIREWALL_LIST_MODIFY" || name === "IPV6_FIREWALL_LIST_REMOVE") {
    const why =
      name === "IPV6_FIREWALL_LIST_MODIFY"
        ? firewallModifyProblem(params)
        : firewallRemoveProblem(params);
    return why ? { refused: why } : { weak: [] };
  }
  return undefined;
}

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
    return cls.kind === "main"
      ? null
      : weak(cls.shapes.filter((x) => WIRELESS_SHAPE_GRADES[x] !== "m4-verified"));
  }
  if (name === "DEVICE_LIST_REBOOT") {
    const why = rebootShapeProblem(params);
    return why && `${name} body refused: ${why}`;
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
  const extra = classifyExtra(name, params);
  if (extra) {
    return "refused" in extra ? `${name} body refused: ${extra.refused}` : weak(extra.weak);
  }
  return null;
}
