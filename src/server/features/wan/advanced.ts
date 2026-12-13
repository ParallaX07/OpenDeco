// Advanced -> MAC Clone, WAN Port, IPTV/VLAN: read-only views of their reads.
// None has a body source for a write yet (docs/protocol/wan.md sections 2-4), so
// there is nothing here that sends. Only values the Deco reports are shown.

import { iptvReadSchema, vlanReadSchema, type IptvView } from "../../../shared/schemas/iptv.ts";
import {
  macCloneClientsSchema,
  macCloneReadSchema,
  type MacCloneView,
} from "../../../shared/schemas/macClone.ts";
import { wanPortReadSchema, type WanPortView } from "../../../shared/schemas/wanPort.ts";
import { decodeText } from "../decode.ts";
import { readMeta, tryGet, type Reads } from "../reads.ts";

const READ_ONLY = "Not supported yet";
const text = (v: string | number | undefined) => (v === undefined ? null : String(v));

export async function loadMacClone(reads: Reads): Promise<MacCloneView> {
  const [r, list] = await Promise.all([
    reads.get("MAC_CLONE_GET"),
    tryGet(reads, "MAC_CLONE_CLIENT_LIST_GET"),
  ]);
  const clients = list ? macCloneClientsSchema.safeParse(list.value) : undefined;
  return {
    ...readMeta([r, list]),
    enabled: macCloneReadSchema.parse(r.value).enable,
    devices: clients?.success
      ? clients.data.client_list.map((c) => ({ mac: c.mac, name: decodeText(c.name) }))
      : null,
    readOnlyReason: READ_ONLY,
  };
}

export async function loadWanPort(reads: Reads): Promise<WanPortView> {
  const r = await reads.get("FIXED_WAN_PORT_GET");
  const v = wanPortReadSchema.parse(r.value);
  return {
    ...readMeta([r]),
    mode: v.type ?? null,
    fixedPort: v.fixed_wan_port ?? null,
    linkedPort: v.linked_port ?? null,
    ports: (v.port_list ?? []).map((p) => ({
      port: p.port,
      isIptv: p.is_iptv === true,
      speedMbps: p.ethernet_physical_speed ?? null,
    })),
    readOnlyReason: READ_ONLY,
  };
}

export async function loadIptv(reads: Reads): Promise<IptvView> {
  const [r, vlan] = await Promise.all([reads.get("IPTV_GET"), tryGet(reads, "VLAN_GET")]);
  const v = iptvReadSchema.parse(r.value);
  const net = vlan ? vlanReadSchema.safeParse(vlan.value) : undefined;
  const nv = net?.success ? net.data.vlan : undefined;
  return {
    ...readMeta([r, vlan]),
    iptvEnabled: v.enable ?? null,
    mode: v.type ?? null,
    vlanId: text(v.vlan_id),
    vlanPriority: text(v.vlan_priority),
    portMode: v.iptv_port?.port_mode ?? null,
    vlanEnabled: nv?.enable ?? null,
    vlanSupported: nv?.support_tag_802_1q ?? null,
    readOnlyReason: READ_ONLY,
  };
}
