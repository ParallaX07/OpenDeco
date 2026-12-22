// Client list service: CLIENT_LIST_GET joined with CLIENT_LIST_SPEED_GET and
// the node names from DEVICE_LIST_GET. Reads only, through the read layer.

import {
  clientTypeSchema,
  type ClientBand,
  type ClientType,
  type ClientView,
} from "../../../shared/schemas/clients.ts";
import { deviceListResultSchema } from "../../../shared/schemas/deviceList.ts";
import {
  clientListResultSchema,
  clientListSpeedResultSchema,
} from "../../../shared/schemas/routerReads.ts";
import { decodeText, nodeName } from "../decode.ts";
import { readMeta, tryGet, type Reads } from "../reads.ts";
import { vendorOf } from "./vendor.ts";

const TYPE_MAP: Record<string, ClientType> = {
  phone: "phone",
  pc: "computer",
  computer: "computer",
  laptop: "computer",
  tablet: "tablet",
  tv: "tv",
  iot_device: "iot",
  iot: "iot",
  entertainment: "entertainment",
  game: "entertainment",
  printer: "printer",
  camera: "camera",
};

export function mapClientType(raw: string | undefined): ClientType {
  return clientTypeSchema.parse(TYPE_MAP[(raw ?? "").toLowerCase()] ?? "other");
}

function bandOf(
  connection: readonly string[] | undefined,
  wireType: string | undefined,
): ClientBand | null {
  if (connection?.includes("band5")) return "5";
  if (connection?.includes("band2_4")) return "2.4";
  if (connection?.includes("wired") || wireType === "wired") return "wired";
  return null;
}

// `isMe` is filled by the route, which knows the request's IP.
export async function loadClients(reads: Reads) {
  const [list, devices, speeds] = await Promise.all([
    reads.get("CLIENT_LIST_GET"),
    reads.get("DEVICE_LIST_GET"),
    tryGet(reads, "CLIENT_LIST_SPEED_GET"),
  ]);
  const clientList = clientListResultSchema.parse(list.value).client_list;
  const nodeNames = new Map<string, string>();
  for (const d of deviceListResultSchema.parse(devices.value).device_list) {
    if (d.device_id) nodeNames.set(d.device_id, nodeName(d.nickname) || d.device_id);
  }
  const speedByMac = new Map<string, { down: number; up: number }>();
  if (speeds) {
    for (const s of clientListSpeedResultSchema.parse(speeds.value).client_list_speed) {
      speedByMac.set(s.mac.toLowerCase(), { down: s.down_speed ?? 0, up: s.up_speed ?? 0 });
    }
  }
  const clients: ClientView[] = clientList.map((c) => {
    const online = c.online === true;
    const link = online ? c.linked_device_info : undefined;
    const band = online ? bandOf(link?.connection_type, c.wire_type) : null;
    const nodeId = link?.device_id ?? null;
    const speed =
      online && speeds ? (speedByMac.get(c.mac.toLowerCase()) ?? { down: 0, up: 0 }) : null;
    const wireless = band === "5" || band === "2.4";
    return {
      mac: c.mac,
      name: decodeText(c.name) || c.mac,
      type: mapClientType(c.client_type),
      online,
      ip: online && c.ip ? c.ip : null,
      nodeId,
      nodeName: nodeId ? (nodeNames.get(nodeId) ?? null) : null,
      band,
      downKBps: speed?.down ?? null,
      upKBps: speed?.up ?? null,
      signalLevel: wireless
        ? (link?.signal_level?.[band === "5" ? "band5" : "band2_4"] ?? null)
        : null,
      signalDbm: wireless
        ? (link?.signal_strength?.[band === "5" ? "band5" : "band2_4"] ?? null)
        : null,
      isMe: false,
      vendor: vendorOf(c.mac),
    };
  });
  return { clients, ...readMeta([list, devices, speeds]) };
}
