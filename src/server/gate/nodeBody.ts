// The body checks of the node and LED writes (docs/protocol/nodes.md, led.md). Each body is one
// whole template; anything else is refused. Pure.

import { sameValue } from "./verify.ts";
import { LOCATION_PRESETS } from "../../shared/schemas/nodes.ts";
import type { Grade } from "../deco/registry.ts";

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => v !== null && typeof v === "object" && !Array.isArray(v);
const keys = (o: Obj) => Object.keys(o).toSorted().join();
const isId = (v: unknown) => typeof v === "string" && v !== "";

export function nicknameProblem(params: unknown): string | null {
  if (!isObj(params) || !isId(params.device_id)) return "no device_id";
  if (keys(params) !== "device_id,nickname") return "a preset takes device_id and nickname only";
  return (LOCATION_PRESETS as readonly unknown[]).includes(params.nickname)
    ? null
    : "not a preset the panel sends";
}

export function rebootProblem(params: unknown): string | null {
  if (!isObj(params) || keys(params) !== "device_list") return "only {device_list} is sent";
  const list = params.device_list;
  const ok =
    Array.isArray(list) &&
    list.length > 0 &&
    list.every((e) => isObj(e) && keys(e) === "device_id" && isId(e.device_id)) &&
    new Set(list.map((e) => (e as Obj).device_id)).size === list.length;
  return ok ? null : "device_list must hold distinct {device_id} entries";
}

// Only the reboot of one Deco is m4-verified (job 111, 2026-12-22); a longer list is its own
// ungraded shape. That the one Deco is a satellite is the gate's check against its fresh read.
export function rebootShapeProblem(params: unknown): string | null {
  const why = rebootProblem(params);
  if (why) return why;
  const n = (params as { device_list: unknown[] }).device_list.length;
  return n === 1 ? null : "rebooting several Decos at once is below m4-verified";
}

// Reboot Schedule shapes, graded one by one. Promote only with the evidence in
// docs/capabilities.md.
// "writeback": an exact echo of the Deco's fresh read while the schedule is off (only the gate,
// which has that read, can tell it from any other "disabled" body).
export type ScheduleShape = "writeback" | "disabled" | "daily" | "weekly";
export const SCHEDULE_SHAPE_GRADES: Readonly<Record<ScheduleShape, Grade>> = {
  writeback: "m4-verified", // job 86, 2026-12-22
  disabled: "inferred",
  daily: "inferred",
  weekly: "inferred",
};

const inRange = (v: unknown, max: number) =>
  typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= max;

export function classifySchedule(
  params: unknown,
): { kind: "ok"; shape: ScheduleShape } | { kind: "refused"; why: string } {
  const refused = (why: string) => ({ kind: "refused" as const, why });
  if (!isObj(params) || keys(params) !== "enable,setting" || typeof params.enable !== "boolean") {
    return refused("only {enable, setting} is sent");
  }
  const s = params.setting;
  if (!isObj(s) || !["mode,time", "day,mode,time"].includes(keys(s))) {
    return refused("setting takes mode, time and day");
  }
  if (s.mode !== "every_day" && s.mode !== "every_week") return refused("unknown mode");
  if (!inRange(s.time, 1439)) return refused("time must be 0-1439 minutes");
  if (s.day !== undefined && !inRange(s.day, 6)) return refused("day must be 0-6");
  if (s.mode === "every_week" && s.day === undefined) return refused("weekly needs a day");
  return {
    kind: "ok",
    shape: !params.enable ? "disabled" : s.mode === "every_day" ? "daily" : "weekly",
  };
}

// The shapes a body may turn out to be, before the Deco's read is at hand.
export const possibleScheduleShapes = (shape: ScheduleShape): ScheduleShape[] =>
  shape === "disabled" ? ["writeback", "disabled"] : [shape];

// The body's shape against the fresh read; undefined for a refused body.
export function scheduleShape(params: unknown, current: unknown): ScheduleShape | undefined {
  const cls = classifySchedule(params);
  if (cls.kind === "refused") return undefined;
  return cls.shape === "disabled" && sameValue(params, current) ? "writeback" : cls.shape;
}

// AUTO_LED_SET echoes the whole read. Only a change of `enable_night_mode` has run on the test M4
// (the LED canary, 2026-12-08), so a body that changes any other key is below m4-verified.
// Needs the fresh read: the body alone does not show what it changes.
export function ledUnverifiedKeys(params: unknown, current: unknown): string[] {
  if (!isObj(params) || !isObj(current)) return ["unreadable"];
  return [...new Set([...Object.keys(params), ...Object.keys(current)])].filter(
    (k) => k !== "enable_night_mode" && params[k] !== current[k],
  );
}
