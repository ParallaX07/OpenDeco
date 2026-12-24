// Write bodies for the client, block and reservation writes, exactly as
// docs/protocol/clients.md gives them: the {"operation","params"} envelope, no
// config_version, the MAC and base64 name echoed as the Deco read them.
// Evidence: rename Atlantis (M5), block/unblock/reservations deco-local (X60);
// Mesh Technology and Specified Connection (Auto, or where the client is now) are
// verified on the test M4; device type, isolation, other pins and remove are inferred
// shapes from the app (docs/protocol/clients.md sections 2 and 9-13).

import type { WriteBody } from "../../deco/port.ts";
import { LINK_ENTRY_KEYS, type LinkPriority } from "../../gate/clientBody.ts";

// The keys of a 0x4012 entry the rename echoes, each only if the read has it.
const ECHOED = ["client_type", "enable_priority", "remain_time", "space_id"] as const;

type ClientEntry = { mac: string; name?: string } & Record<string, unknown>;

// The sparse entry the app's rename screen sends. `user_set_name_type` is
// write-only (the GET never reports it): without it the Deco acknowledges and
// keeps the old name. Never the whole client object, never owner_id.
function entryBody(entry: ClientEntry, over: { name?: string; client_type?: string }): WriteBody {
  const item: Record<string, unknown> = {
    mac: entry.mac,
    name: over.name ?? entry.name,
    user_set_name_type: true,
  };
  for (const key of ECHOED) if (entry[key] !== undefined) item[key] = entry[key];
  if (over.client_type !== undefined) item.client_type = over.client_type;
  return { operation: "set", params: { client_list: [item] } };
}

export const buildRename = (entry: ClientEntry, nameB64: string): WriteBody =>
  entryBody(entry, { name: nameB64 });

// Inferred shape: the rename entry with a different client_type, the name
// echoed as read.
export const buildDeviceType = (entry: ClientEntry, clientType: string): WriteBody =>
  entryBody(entry, { client_type: clientType });

export const buildBlock = (e: { mac: string; name: string; client_type: string }): WriteBody => ({
  operation: "block",
  params: {
    client_list: [{ mac: e.mac, name: e.name, client_type: e.client_type }],
  },
});

// Bare MAC strings, not objects.
export const buildUnblock = (mac: string): WriteBody => ({
  operation: "unblock",
  params: { client_list: [mac] },
});

export const buildReservationAdd = (mac: string, ip: string): WriteBody => ({
  operation: "add",
  params: { reservation_list: [{ mac, ip }] },
});

// Flat params, no list.
export const buildReservationEdit = (
  original: { mac: string; ip: string },
  next: { mac: string; ip: string },
): WriteBody => ({
  operation: "edit",
  params: { original_mac: original.mac, original_ip: original.ip, mac: next.mac, ip: next.ip },
});

export const buildReservationRemove = (mac: string): WriteBody => ({
  operation: "remove",
  params: { reservation_list: [mac] },
});

// --- settings the app sends with user_set_name_type false ---

const settingBody = (
  entry: ClientEntry,
  keys: readonly string[],
  over: Record<string, unknown>,
): WriteBody => {
  const item: Record<string, unknown> = { mac: entry.mac };
  for (const key of keys) if (entry[key] !== undefined) item[key] = entry[key];
  return {
    operation: "set",
    params: { client_list: [{ ...item, ...over, user_set_name_type: false }] },
  };
};

// The app's list form (section 9): no name, the current priority values echoed.
export const buildIsolation = (entry: ClientEntry, enabled: boolean): WriteBody =>
  settingBody(entry, ["enable_priority", "remain_time", "space_id"], { enable_isolation: enabled });

// High Priority (docs/protocol/qos.md): the partial entry, no name and no time_period.
export const buildPriority = (entry: ClientEntry, on: boolean, seconds: number): WriteBody =>
  settingBody(entry, ["client_type", "space_id"], {
    enable_priority: on,
    remain_time: seconds,
  });

// Nine keys (section 11): the only one that adds owner_id.
export const buildMesh = (entry: ClientEntry, enabled: boolean): WriteBody =>
  settingBody(
    entry,
    ["name", "client_type", "owner_id", "space_id", "enable_priority", "remain_time"],
    { client_mesh: enabled },
  );

// The whole entry the app holds, with link_priority replaced (section 10).
export const buildLink = (entry: ClientEntry, link: LinkPriority): WriteBody =>
  settingBody(entry, LINK_ENTRY_KEYS, { link_priority: link });

export const buildGlobalIsolation = (enable: boolean): WriteBody => ({
  operation: "set",
  params: { enable },
});

export const buildRemove = (macs: readonly string[]): WriteBody => ({
  operation: "remove",
  params: { client_list: macs.map((mac) => ({ mac })) },
});
