// WIFI_SCHEDULE_SETTINGS_SET (0x43C3) turns radios off (docs/protocol/eco.md). The full five
// keys, and the guards an enable must pass whatever the caller allows. Pure.

import { macKey } from "../../shared/mac.ts";
import { deviceListResultSchema } from "../../shared/schemas/deviceList.ts";
import { clientListResultSchema } from "../../shared/schemas/routerReads.ts";
import {
  scheduleReadSchema,
  scheduleWriteSchema,
  systemTimeReadSchema,
} from "../../shared/schemas/wifi.ts";
import type { Grade } from "../deco/registry.ts";

// "off" is the write-back of a schedule that is already off; "turn-off" takes it from on to off.
// Neither is verified on the test M4: job 43 sent has_set_wifi_schedule false (the panel sends true),
// was off to off, and ended failed (docs/capabilities.md).
export type ScheduleShape = "off" | "turn-off" | "edit" | "on";
export const WIFI_SCHEDULE_SHAPE_GRADES: Readonly<Record<ScheduleShape, Grade>> = {
  off: "upstream-verified",
  "turn-off": "inferred",
  edit: "inferred",
  on: "inferred",
};

type Body = ReturnType<typeof scheduleWriteSchema.parse>;

export function wifiScheduleProblem(params: unknown): string | null {
  const p = scheduleWriteSchema.safeParse(params);
  if (!p.success) return "the body is not the five schedule keys";
  // Turning it off is never refused for its times.
  return p.data.enable && p.data.time_begin === p.data.time_end
    ? "start and end must differ"
    : null;
}

export const possibleScheduleShapesFor = (params: unknown): ScheduleShape[] =>
  (params as { enable?: unknown }).enable === true ? ["on"] : ["off", "turn-off", "edit"];

export function wifiScheduleShape(params: unknown, current: unknown): ScheduleShape | null {
  const cur = scheduleReadSchema.safeParse(current);
  if (!cur.success || wifiScheduleProblem(params)) return null;
  const p = params as Body;
  if (p.enable) return "on";
  const asRead =
    p.time_begin === cur.data.time_begin &&
    p.time_end === cur.data.time_end &&
    p.enable_band2_4 === cur.data.enable_band2_4;
  if (!asRead) return "edit";
  return cur.data.enable ? "turn-off" : "off";
}

const UNKNOWN_LINK = "cannot tell whether the panel host is wired to the main Deco";

// The panel host must be a wired client of the MAIN Deco: it keeps working while Wi-Fi is off.
export function wiredToMainProblem(
  hostMacs: readonly string[] | undefined,
  clients: unknown,
  devices: unknown,
): string | null {
  const list = clientListResultSchema.safeParse(clients);
  const nodes = deviceListResultSchema.safeParse(devices);
  if (!hostMacs?.length || !list.success || !nodes.success) return UNKNOWN_LINK;
  const main = nodes.data.device_list.find((n) => n.role === "master")?.device_id;
  const mine = new Set(hostMacs.map(macKey).filter((m) => m !== ""));
  const seen = list.data.client_list.filter((c) => c.online === true && mine.has(macKey(c.mac)));
  if (!main || seen.length === 0) return UNKNOWN_LINK;
  const wired = seen.every(
    (c) =>
      c.wire_type === "wired" &&
      (c as { linked_device_info?: { device_id?: unknown } }).linked_device_info?.device_id ===
        main,
  );
  return wired ? null : "the panel host is not wired to the main Deco";
}

// Minutes after midnight in the Deco's own zone, from its own clock; null when unreadable.
export function decoMinutes(clock: unknown): number | null {
  const c = systemTimeReadSchema.safeParse(clock);
  if (!c.success) return null;
  try {
    const parts = new Intl.DateTimeFormat("en-GB", {
      timeZone: c.data.tz_region,
      hourCycle: "h23",
      hour: "2-digit",
      minute: "2-digit",
    }).formatToParts(c.data.time * 1000);
    const at = (type: string) => Number(parts.find((p) => p.type === type)!.value);
    return at("hour") * 60 + at("minute");
  } catch {
    return null; // not a time zone name
  }
}

export function scheduleWindowProblem(
  params: unknown,
  clock: unknown,
  marginMin: number,
): string | null {
  const now = decoMinutes(clock);
  if (now === null) return "the Deco's clock cannot be read, so the window cannot be checked";
  const { time_begin: begin, time_end: end } = params as Body;
  const active = begin < end ? now >= begin && now < end : now >= begin || now < end;
  if (active) return "the window contains the current time on the Deco: Wi-Fi would go off at once";
  const until = (begin - now + 1440) % 1440;
  return until <= marginMin
    ? `the window starts in ${until} minutes; it must start more than ${marginMin} minutes from now`
    : null;
}
