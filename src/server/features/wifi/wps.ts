// WPS (0x4215 / 0x4216, docs/protocol/wifi.md "Additions 2026-12-22" D): one Deco at a time,
// start or stop. The write is guarded and not enabled, so the gate refuses it today. Nothing is
// ever re-sent and a join is never undone.

import type { z } from "zod";
import { deviceListResultSchema } from "../../../shared/schemas/deviceList.ts";
import {
  wirelessReadSchema,
  wpsReadSchema,
  type WpsView,
  type wpsRequestSchema,
} from "../../../shared/schemas/wifi.ts";
import type { WriteBody } from "../../deco/port.ts";
import { WPS_SHAPE_GRADES, checkWpsState } from "../../gate/wpsBody.ts";
import { nodeName } from "../decode.ts";
import { refuse, type Started } from "../ipv6/ipv6.ts";
import { readMeta, type Reads } from "../reads.ts";
import { submit, type Deps } from "./wifi.ts";

export async function loadWps(reads: Reads): Promise<WpsView> {
  const [wps, devices, wireless] = await Promise.all([
    reads.get("WPS_GET"),
    reads.get("DEVICE_LIST_GET"),
    reads.get("WIRELESS_GET"),
  ]);
  const state = wpsReadSchema.parse(wps.value);
  const nodes = deviceListResultSchema.parse(devices.value).device_list;
  const w = wirelessReadSchema.parse(wireless.value);
  return {
    ...readMeta([wps, devices, wireless]),
    devices: state.wps_list
      .map((d) => {
        const n = nodes.find((x) => x.device_id === d.device_id);
        return {
          id: d.device_id,
          name: (n && nodeName(n.nickname, n.custom_nickname)) || d.device_id,
          main: n?.role === "master",
          scanning: d.wps_state !== "idle",
          remainingSeconds: d.remaing_time,
          joined: d.client_accessed,
          errorCode: d.last_error_code,
        };
      })
      .toSorted((a, b) => Number(b.main) - Number(a.main)),
    seconds: state.scanning_time,
    hidden: [w.band2_4?.host?.enable_hide_ssid, w.band5_1?.host?.enable_hide_ssid].includes(true),
    verified: WPS_SHAPE_GRADES.start === "m4-verified" && WPS_SHAPE_GRADES.stop === "m4-verified",
  };
}

export function buildWpsBody(
  req: z.infer<typeof wpsRequestSchema>,
  read: unknown,
): WriteBody | null {
  const state = wpsReadSchema.safeParse(read);
  const cur = state.success
    ? state.data.wps_list.find((d) => d.device_id === req.deviceId)
    : undefined;
  if (!state.success || !cur) return null;
  return {
    operation: "set",
    params: {
      wps_list: [
        {
          device_id: cur.device_id,
          wps_state: req.action === "start" ? "scanning" : "idle",
          remaing_time: state.data.scanning_time, // the app sends it on stop too
          client_accessed: cur.client_accessed,
          last_error_code: cur.last_error_code,
        },
      ],
    },
  };
}

export async function saveWps(deps: Deps, req: z.infer<typeof wpsRequestSchema>): Promise<Started> {
  deps.reads.invalidate("WPS_GET", "WIRELESS_GET");
  const [wps, wireless] = await Promise.all([
    deps.reads.get("WPS_GET"),
    deps.reads.get("WIRELESS_GET"),
  ]);
  const body = buildWpsBody(req, wps.value);
  if (!body) return refuse("invalid", "That Deco is not in the WPS list", "unsupported");
  const why = checkWpsState(body.params, wps.value, wireless.value);
  if (why) return refuse("invalid", why, "unsupported");
  const path = `wps_list.[device_id=${req.deviceId}].device_id`;
  return submit(
    deps,
    {
      area: "wps",
      write: "WPS_SET",
      read: "WPS_GET",
      body,
      // The item's id only names the list row: the state is judged by the gate (wpsBody.ts).
      paths: [path],
      expected: { [path]: req.deviceId },
      disruptive: true,
      confirm: req.confirm,
    },
    ["WPS_GET", "CLIENT_LIST_GET"],
  );
}
