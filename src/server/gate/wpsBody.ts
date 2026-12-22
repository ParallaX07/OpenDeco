// WPS_SET (0x4216): one Deco's item, start ("scanning") or stop ("idle"); docs/protocol/wifi.md
// "Additions 2026-12-22" D. Guarded (denylist.ts) and not enabled. A join cannot be undone and is
// never restored; nothing is ever re-sent. Pure.

import { wirelessReadSchema, wpsReadSchema, wpsWriteSchema } from "../../shared/schemas/wifi.ts";
import type { Grade } from "../deco/registry.ts";

export type WpsShape = "start" | "stop";
export const WPS_SHAPE_GRADES: Readonly<Record<WpsShape, Grade>> = {
  start: "inferred",
  stop: "inferred",
};

export const wpsShape = (params: unknown): WpsShape =>
  wpsWriteSchema.parse(params).wps_list[0]!.wps_state === "scanning" ? "start" : "stop";

export const wpsProblem = (params: unknown): string | null =>
  wpsWriteSchema.safeParse(params).success ? null : "the body is not one Deco's WPS item";

const item = (params: unknown) => wpsWriteSchema.parse(params).wps_list[0]!;

export function checkWpsState(params: unknown, wps: unknown, wireless: unknown): string | null {
  const read = wpsReadSchema.safeParse(wps);
  if (!read.success) return "the Deco did not report WPS";
  const sent = item(params);
  const cur = read.data.wps_list.find((n) => n.device_id === sent.device_id);
  if (!cur) return "that Deco is not in the WPS list";
  if (
    sent.client_accessed !== cur.client_accessed ||
    sent.last_error_code !== cur.last_error_code ||
    sent.remaing_time !== read.data.scanning_time
  ) {
    return "the body does not match the Deco's WPS state";
  }
  if (sent.wps_state === "idle") return null;
  if (read.data.wps_list.some((n) => n.wps_state !== "idle")) {
    return "WPS is already running: one Deco at a time";
  }
  const w = wirelessReadSchema.safeParse(wireless);
  const hidden = w.success
    ? [w.data.band2_4?.host?.enable_hide_ssid, w.data.band5_1?.host?.enable_hide_ssid]
    : [];
  return hidden.length === 2 && hidden.every((h) => h === false)
    ? null
    : "WPS is not available while the network name is hidden";
}

// The read-back: scanning, or already idle because a device joined; a stop reads idle.
export function wpsVerifyProblem(params: unknown, current: unknown): string | null {
  const sent = item(params);
  const read = wpsReadSchema.safeParse(current);
  const cur = read.success
    ? read.data.wps_list.find((n) => n.device_id === sent.device_id)
    : undefined;
  if (cur?.wps_state === sent.wps_state) return null;
  // A join proves the start only if none was recorded before it (the body echoes the snapshot).
  const joined = cur?.client_accessed === true && !sent.client_accessed;
  if (sent.wps_state === "scanning" && cur?.wps_state === "idle" && joined) return null;
  return `WPS does not read ${sent.wps_state}`;
}
