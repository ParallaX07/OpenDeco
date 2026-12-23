// ECO Mode (0x43C0 / 0x43C1, docs/protocol/eco.md): read-modify-write of the whole object,
// low_power only. The gate grades the body and refuses it until it is verified on the M4.

import type { z } from "zod";
import {
  ecoReadSchema,
  type EcoView,
  type ecoRequestSchema,
} from "../../../shared/schemas/wifi.ts";
import type { WriteBody } from "../../deco/port.ts";
import { ECO_SHAPE_GRADES } from "../../gate/ecoBody.ts";
import { refuse, type Started } from "../ipv6/ipv6.ts";
import { readMeta, type Reads } from "../reads.ts";
import { submit, type Deps } from "./wifi.ts";

export const ECO_PATHS = [
  "enable",
  "power_mode.type",
  "power_mode.schedule_mode",
  "power_mode.time_begin",
  "power_mode.time_end",
];

export async function loadEco(reads: Reads): Promise<EcoView> {
  const r = await reads.get("ECO_MODE_SETTINGS_GET");
  const eco = ecoReadSchema.safeParse(r.value);
  return {
    ...readMeta([r]),
    eco: eco.success
      ? {
          enabled: eco.data.enable,
          type: eco.data.power_mode.type,
          scheduleMode: eco.data.power_mode.schedule_mode,
          timeBegin: eco.data.power_mode.time_begin,
          timeEnd: eco.data.power_mode.time_end,
        }
      : null,
    // Turning it on and off are both needed before the switch is offered. A time change ("edit")
    // is not: the panel shows the schedule read-only.
    verified: ECO_SHAPE_GRADES.on === "m4-verified" && ECO_SHAPE_GRADES.off === "m4-verified",
  };
}

// The body from the read: off keeps the power_mode as read; on is low_power with the chosen
// schedule; `duration` (the Deco's counters) goes back as read.
export function buildEcoBody(
  req: z.infer<typeof ecoRequestSchema>,
  read: unknown,
): WriteBody | null {
  const cur = ecoReadSchema.safeParse(read);
  if (!cur.success) return null;
  const { type, schedule_mode, time_begin, time_end } = cur.data.power_mode;
  const custom = req.scheduleMode === "custom";
  return {
    operation: "set",
    params: {
      enable: req.enabled,
      has_set_eco_mode: true,
      power_mode: req.enabled
        ? {
            type: "low_power",
            schedule_mode: req.scheduleMode,
            time_begin: custom ? req.timeBegin : time_begin,
            time_end: custom ? req.timeEnd : time_end,
          }
        : { type, schedule_mode, time_begin, time_end },
      duration: cur.data.duration,
    },
  };
}

export async function saveEco(deps: Deps, req: z.infer<typeof ecoRequestSchema>): Promise<Started> {
  deps.reads.invalidate("ECO_MODE_SETTINGS_GET");
  const current = (await deps.reads.get("ECO_MODE_SETTINGS_GET")).value;
  const body = buildEcoBody(req, current);
  if (!body) return refuse("invalid", "The Deco did not report ECO Mode", "unsupported");
  // The read may be cached (a post-write lockout): every setting the body copies from it must
  // still hold. ceiling: not `duration`, the Deco's own counters, which move by themselves.
  const sent = (body.params as { power_mode: Record<string, unknown> }).power_mode;
  const copied = !req.enabled
    ? ["type", "schedule_mode", "time_begin", "time_end"]
    : req.scheduleMode === "custom"
      ? []
      : ["time_begin", "time_end"];
  const values = Object.fromEntries(copied.map((k) => [`power_mode.${k}`, sent[k]]));
  return submit(
    deps,
    {
      area: "eco",
      write: "ECO_MODE_SETTINGS_SET",
      read: "ECO_MODE_SETTINGS_GET",
      body,
      // has_set_eco_mode is sent but not verified (docs/protocol/eco.md).
      paths: ECO_PATHS,
      disruptive: true,
      confirm: req.confirm,
      expectedPaths: { read: "ECO_MODE_SETTINGS_GET", values },
    },
    ["ECO_MODE_SETTINGS_GET", "COMP_NEGOTIATE", "CLIENT_LIST_GET"],
  );
}
