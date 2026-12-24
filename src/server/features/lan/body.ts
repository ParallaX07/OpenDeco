// Write bodies for Port Forwarding, UPnP, SIP ALG, DDNS (off only) and Static Routing, exactly as
// docs/protocol/lan.md gives them: the {"operation","params"} envelope, no config_version.
// Enum strings are lowercase; `service_name` is base64; ports are strings "N" or "A-B".
// Evidence: deco-local (X60, sent live) and the Deco app 3.10.795 data models; run on the test M4 (jobs 62-76:
// UPnP, SIP ALG, Port Forwarding, Static Routing, m4-verified), DHCP (jobs 77-80) and LAN IP (job 81,
// write-back only). DDNS off was never run.

import type { WriteBody } from "../../deco/port.ts";

type Obj = Record<string, unknown>;
const b64 = (s: string) => Buffer.from(s, "utf8").toString("base64");

// --- Port Forwarding 0x40B1 / 0x40B2 / 0x40B3 ---

export type PfBodyFields = {
  name: string;
  protocol: string;
  externalPort: string;
  internalIp: string;
  internalPort: string;
};

const pfParams = (f: PfBodyFields, serviceType: string): Obj => ({
  service_type: serviceType,
  service_name: b64(f.name),
  external_port: f.externalPort,
  internal_ip: f.internalIp,
  internal_port: f.internalPort,
  protocol: f.protocol,
});

// The Add body. `external_ip` / `external_subnet` are left out (PF component v3/v4 only).
export const pfAdd = (f: PfBodyFields): WriteBody => ({
  operation: "add",
  params: pfParams(f, "custom"),
});

// The read item with the changed fields, so a key this firmware sends survives (the id included).
export const pfEdit = (item: Obj, f: PfBodyFields): WriteBody => ({
  operation: "edit",
  params: {
    ...item,
    ...pfParams(f, typeof item.service_type === "string" ? item.service_type : "custom"),
  },
});

export const pfDelete = (id: string): WriteBody => ({
  operation: "delete",
  params: { port_forwarding_id: id },
});

// The undo of a delete: the read item as an Add (no id: the Deco gives the rule a new one).
export const pfAddFromItem = (item: Obj): WriteBody => {
  const { port_forwarding_id: _id, ...rest } = item;
  return { operation: "add", params: rest };
};

// The undo of an edit: the read item as it was.
export const pfEditFromItem = (item: Obj): WriteBody => ({
  operation: "edit",
  params: { ...item },
});

// --- UPnP 0x424B and SIP ALG 0x421E (v1: one key) ---

export const enableBody = (enable: boolean): WriteBody => ({
  operation: "set",
  params: { enable },
});

// --- DDNS 0x40D1: turn off, and nothing else ---

// The only DDNS body this panel can build. There is no parameter: a provider, a credential or
// `mode:"tp_link"` cannot be expressed (the gate refuses any other body too, gate/policy.ts).
export const ddnsOffBody = (): WriteBody => ({ operation: "set", params: { ddns_status: false } });

// --- Static Routing 0x4299 / 0x4297 / 0x4296 ---

export type RouteBodyFields = { name: string; ip: string; mask: string; gateway: string };

// `name` is sent as plain text, as the app does (lan.md section 5): the M4 stores it plain (jobs 72-76,
// 2026-12-21). deco-local's base64 is for the X60.
const routeParams = (f: RouteBodyFields): Obj => ({
  name: f.name,
  ip: f.ip,
  mask: f.mask,
  gateway: f.gateway,
  interface: "lan",
});

export const routeAdd = (f: RouteBodyFields): WriteBody => ({
  operation: "add",
  params: { enable: true, ...routeParams(f) },
});

// The read item with the changed fields (id and enable kept).
export const routeEdit = (item: Obj, f: RouteBodyFields): WriteBody => ({
  operation: "edit",
  params: { ...item, ...routeParams(f) },
});

export const routeRemove = (id: string): WriteBody => ({
  operation: "remove",
  params: { route_static_id_list: [id] },
});

export const routeAddFromItem = (item: Obj): WriteBody => {
  const { id: _id, ...rest } = item;
  return { operation: "add", params: rest };
};
export const routeEditFromItem = (item: Obj): WriteBody => ({
  operation: "edit",
  params: { ...item },
});
