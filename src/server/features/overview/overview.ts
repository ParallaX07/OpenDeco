// Overview service: internet status, WAN IP, nodes with backhaul and client
// counts, total speed. Reads only, through the read layer.

import { deviceListResultSchema } from "../../../shared/schemas/deviceList.ts";
import type {
  OverviewInternetView,
  OverviewNodesView,
  OverviewView,
} from "../../../shared/schemas/overview.ts";
import {
  clientListResultSchema,
  clientListSpeedResultSchema,
  deviceListSpeedResultSchema,
  internetResultSchema,
  ipv4ResultSchema,
} from "../../../shared/schemas/routerReads.ts";
import { nodeName } from "../decode.ts";
import { readMeta, tryGet, type ReadResult, type Reads } from "../reads.ts";

const level = (v: string | undefined): number | null => {
  const n = Number(v);
  return v !== undefined && Number.isFinite(n) ? n : null;
};

function internetCard(internetRead: ReadResult, wanRead: ReadResult | null): OverviewInternetView {
  const net = internetResultSchema.parse(internetRead.value);
  const ipStatus = net.ipv4?.inet_status;
  const wan = wanRead ? ipv4ResultSchema.parse(wanRead.value).wan : undefined;
  return {
    ...readMeta([internetRead, wanRead]),
    internet: {
      status: ipStatus === "online" || ipStatus === "offline" ? ipStatus : "unknown",
      cablePlugged: net.link_status ? net.link_status === "plugged" : null,
      connectType: net.ipv4?.connect_type ?? null,
    },
    wan: {
      ip: wan?.ip_info?.ip ?? net.ipv4?.ip_info?.ip ?? null,
      type: wan?.dial_type ?? net.ipv4?.connect_type ?? null,
    },
  };
}

function nodeCards(devices: ReadResult): OverviewNodesView["nodes"] {
  return (
    deviceListResultSchema
      .parse(devices.value)
      .device_list.map((d, i): OverviewNodesView["nodes"][number] => {
        const id = d.device_id ?? `node-${i}`;
        const main = d.role === "master";
        const conn = d.connection_type ?? [];
        const band = conn.includes("band5") ? "5" : conn.includes("band2_4") ? "2.4" : null;
        const type = conn.includes("wired") ? "wired" : band ? "wireless" : "unknown";
        const sig = band === "5" ? d.signal_level?.band5 : d.signal_level?.band2_4;
        return {
          id,
          name: nodeName(d.nickname, d.custom_nickname) || id,
          role: main ? "main" : "satellite",
          model: d.device_model ?? null,
          firmware: d.software_ver ?? null,
          mac: d.mac ?? null,
          ip: d.ip ?? null,
          online: (d.group_status ?? "connected") === "connected",
          backhaul: main
            ? null
            : { type, band, signalLevel: type === "wireless" ? level(sig) : null },
        };
      })
      // Main node first.
      .toSorted((a, b) => Number(b.role === "main") - Number(a.role === "main"))
  );
}

export async function loadOverviewInternet(reads: Reads): Promise<OverviewInternetView> {
  const [internetRead, wanRead] = await Promise.all([
    reads.get("INTERNET_GET"),
    tryGet(reads, "IPV4_GET"),
  ]);
  return internetCard(internetRead, wanRead);
}

export async function loadOverviewNodes(reads: Reads): Promise<OverviewNodesView> {
  const devices = await reads.get("DEVICE_LIST_GET");
  return { ...readMeta([devices]), nodes: nodeCards(devices) };
}

export async function loadOverview(reads: Reads): Promise<OverviewView> {
  const [devices, clientsRead, internetRead, wanRead, nodeSpeedRead, clientSpeedRead] =
    await Promise.all([
      reads.get("DEVICE_LIST_GET"),
      reads.get("CLIENT_LIST_GET"),
      reads.get("INTERNET_GET"),
      tryGet(reads, "IPV4_GET"),
      tryGet(reads, "DEVICE_LIST_SPEED_GET"),
      tryGet(reads, "CLIENT_LIST_SPEED_GET"),
    ]);

  const clientList = clientListResultSchema.parse(clientsRead.value).client_list;
  const online = clientList.filter((c) => c.online === true);
  const perNode = new Map<string, number>();
  for (const c of online) {
    const id = c.linked_device_info?.device_id;
    if (id) perNode.set(id, (perNode.get(id) ?? 0) + 1);
  }

  const nodeSpeed = new Map<string, { down: number; up: number }>();
  if (nodeSpeedRead) {
    for (const s of deviceListSpeedResultSchema.parse(nodeSpeedRead.value).device_list_speed) {
      nodeSpeed.set(s.device_id, { down: s.down_speed ?? 0, up: s.up_speed ?? 0 });
    }
  }

  const nodes = nodeCards(devices).map((n) => ({
    ...n,
    clientCount: perNode.get(n.id) ?? 0,
    downKBps: nodeSpeed.get(n.id)?.down ?? null,
    upKBps: nodeSpeed.get(n.id)?.up ?? null,
  }));

  let speed: OverviewView["speed"] = null;
  if (clientSpeedRead) {
    const onlineMacs = new Set(online.map((c) => c.mac.toLowerCase()));
    speed = { downKBps: 0, upKBps: 0 };
    for (const s of clientListSpeedResultSchema.parse(clientSpeedRead.value).client_list_speed) {
      if (!onlineMacs.has(s.mac.toLowerCase())) continue;
      speed.downKBps += s.down_speed ?? 0;
      speed.upKBps += s.up_speed ?? 0;
    }
  }

  return {
    ...internetCard(internetRead, wanRead),
    ...readMeta([devices, clientsRead, internetRead, wanRead, nodeSpeedRead, clientSpeedRead]),
    nodes,
    clients: { online: online.length, total: clientList.length },
    speed,
  };
}
