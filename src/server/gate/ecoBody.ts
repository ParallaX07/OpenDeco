// ECO_MODE_SETTINGS_SET (0x43C1): the whole object, read-modify-write (docs/protocol/eco.md).
// The panel offers the low_power type only. Pure.

import { ecoReadSchema, ecoWriteSchema } from "../../shared/schemas/wifi.ts";
import type { Grade } from "../deco/registry.ts";
import { sameValue } from "./verify.ts";

// "off" is ECO Mode off with the power_mode as read (a write-back, or turning it off).
export type EcoShape = "off" | "edit" | "on";
export const ECO_SHAPE_GRADES: Readonly<Record<EcoShape, Grade>> = {
  off: "upstream-verified", // X60 write-back only (deco-local)
  edit: "inferred",
  on: "inferred",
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
export const possibleEcoShapes = (params: unknown): EcoShape[] =>
  (params as { enable?: unknown }).enable === true ? ["on"] : ["off", "edit"];

export function ecoShape(params: unknown, current: unknown): EcoShape | null {
  const cur = ecoReadSchema.safeParse(current);
  if (!cur.success || ecoProblem(params)) return null;
  const p = params as { enable: boolean; power_mode: object; duration: object };
  // `duration` holds the Deco's own counters: the same keys, sent as read.
  if (!sameValue(Object.keys(p.duration).sort(), Object.keys(cur.data.duration).sort()))
    return null;
  if (p.enable) return "on";
  return sameValue(p.power_mode, cur.data.power_mode) ? "off" : "edit";
}
