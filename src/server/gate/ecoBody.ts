// ECO_MODE_SETTINGS_SET (0x43C1): the whole object, read-modify-write (docs/protocol/eco.md).
// The panel offers the low_power type only. Pure.

import { ecoReadSchema, ecoWriteSchema } from "../../shared/schemas/wifi.ts";
import type { Grade } from "../deco/registry.ts";
import { sameValue } from "./verify.ts";

// "off" is ECO Mode off with the power_mode as read (a write-back, or turning it off). "on" is
// low_power all_day with the power_mode as read. Everything else is "edit", never sent to the test M4.
export type EcoShape = "off" | "edit" | "on";
export const ECO_SHAPE_GRADES: Readonly<Record<EcoShape, Grade>> = {
  off: "m4-verified", // job 92 (write-back) and job 94 (on to off), 2026-12-22
  edit: "inferred",
  on: "m4-verified", // job 93, 2026-12-22, low_power all_day
};

export function ecoProblem(params: unknown): string | null {
  const p = ecoWriteSchema.safeParse(params);
  if (!p.success) return "the body is not the whole ECO Mode object";
  const { enable, power_mode: m } = p.data;
  if (enable && m.type !== "low_power") return "only low_power is offered";
  if (enable && m.schedule_mode === "custom" && m.time_begin === m.time_end) {
    return "start and end must differ";
  }
  return null;
}

// What the body alone could be; the fresh read decides.
export function possibleEcoShapes(params: unknown): EcoShape[] {
  const p = params as { enable?: unknown; power_mode?: Record<string, unknown> };
  if (p.enable !== true) return ["off", "edit"];
  const m = p.power_mode;
  return m?.type === "low_power" && m.schedule_mode === "all_day" ? ["on", "edit"] : ["edit"];
}

export function ecoShape(params: unknown, current: unknown): EcoShape | null {
  const cur = ecoReadSchema.safeParse(current);
  if (!cur.success || ecoProblem(params)) return null;
  const p = params as { enable: boolean; power_mode: object; duration: object };
  // `duration` holds the Deco's own counters: the same keys, sent as read.
  if (!sameValue(Object.keys(p.duration).sort(), Object.keys(cur.data.duration).sort()))
    return null;
  if (!sameValue(p.power_mode, cur.data.power_mode)) return "edit";
  if (!p.enable) return "off";
  return possibleEcoShapes(params).includes("on") ? "on" : "edit";
}
