// The body checks of BANDWIDTH_SET and MONTHLY_REPORT_MGR_SET (docs/protocol/qos.md,
// docs/protocol/report.md). Pure.

import { bandwidthIsSet, QOS_KBPS_PER_MBPS, QOS_KEPT_OFF } from "../../shared/schemas/qos.ts";

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => v !== null && typeof v === "object" && !Array.isArray(v);
const keys = (o: Obj) => Object.keys(o).toSorted().join();

const BANDWIDTH_KEYS =
  "bandwidth_mode,downstream_bandwidth,downstream_bandwidth_max,enable,has_set_bandwidth,upstream_bandwidth,upstream_bandwidth_max";
const RATES = ["upstream_bandwidth", "downstream_bandwidth"] as const;

// The whole template. A rate under 1 Mbps is never sent, on or off: it would starve the line,
// and the stored 100 of a Deco with QoS never set up is not a rate to write back.
export function bandwidthProblem(params: unknown): string | null {
  if (!isObj(params) || keys(params) !== BANDWIDTH_KEYS) {
    return "only the app's bandwidth fields are sent";
  }
  if (typeof params.enable !== "boolean") return "enable must be a boolean";
  // "speedtest" mode would ask TP-Link's cloud for the rates.
  if (params.bandwidth_mode !== "custom") return 'bandwidth_mode must be "custom"';
  if (params.has_set_bandwidth !== true) return "has_set_bandwidth must be true";
  for (const k of RATES) {
    const v = params[k];
    const max = params[`${k}_max`];
    if (!Number.isInteger(v) || !Number.isInteger(max)) return `${k} must be whole Kbps`;
    if ((v as number) < QOS_KBPS_PER_MBPS) return `${k} is under 1 Mbps`;
    if ((v as number) > (max as number)) return `${k} is above the Deco's maximum`;
  }
  return null;
}

export const QOS_ON_UNSET =
  "the Deco reports QoS on with no bandwidth set: fix it in the Deco app first";
export const QOS_NO_AUTO_ON = `undoing this would turn QoS back on, which only a Revert you press may do: ${QOS_KEPT_OFF}, turn it on yourself if you want it`;

// Verified on the test M4 with QoS on before and after (a write-back and a rate change, jobs 124-125).
// Switching it off, or on from off, has never been sent: only the live script may.
export const QOS_SWITCH_UNTESTED =
  "turning QoS on or off is not tested on this Deco: do it in the Deco app";

export function bandwidthShapeProblem(params: unknown, current: unknown): string | null {
  return isObj(params) && params.enable === true && isObj(current) && current.enable === true
    ? null
    : QOS_SWITCH_UNTESTED;
}

// The write switched QoS off from on, so sending the snapshot back switches it on.
export function bandwidthRevertTurnsOn(params: unknown, snapshot: unknown): boolean {
  return isObj(params) && params.enable === false && isObj(snapshot) && snapshot.enable === true;
}

// Against the Deco's fresh read: the maxima are its own, not the caller's.
export function bandwidthStateProblem(
  params: unknown,
  current: unknown,
  isUndo = false,
): string | null {
  const why = bandwidthProblem(params);
  if (why) return why;
  if (!isObj(current)) return "the Deco's bandwidth settings were not readable";
  // QoS on with no usable rates: an undo would switch it off and could never be verified.
  if (!isUndo && current.enable === true && !bandwidthIsSet(current)) return QOS_ON_UNSET;
  const sent = params as Obj;
  return RATES.every((k) => sent[`${k}_max`] === current[`${k}_max`])
    ? null
    : "the Deco reports another maximum bandwidth";
}

// What an undo is held to and verified against: only the switch and, when the Deco had rates
// before, the two rates. has_set_bandwidth stays true after any write.
export function bandwidthUndoCompares(path: string, snapshot: unknown): boolean {
  if (path === "enable") return true;
  return (RATES as readonly string[]).includes(path) && isObj(snapshot) && bandwidthIsSet(snapshot);
}

export function reportSettingProblem(params: unknown): string | null {
  return isObj(params) && keys(params) === "enable" && typeof params.enable === "boolean"
    ? null
    : "only {enable} is sent";
}
