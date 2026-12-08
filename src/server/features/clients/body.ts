// Write bodies for the client, block and reservation writes, exactly as
// docs/protocol/clients.md gives them: the {"operation","params"} envelope, no
// config_version, the MAC and base64 name echoed as the Deco read them.
// Evidence: rename Atlantis (M5), block/unblock/reservations deco-local (X60),
// device type is an inferred shape (no upstream has changed client_type).

import type { WriteBody } from "../../deco/port.ts";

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

export const buildBlock = (e: { mac: string; name?: string; client_type?: string }): WriteBody => ({
  operation: "block",
  params: {
    client_list: [{ mac: e.mac, name: e.name ?? "", client_type: e.client_type ?? "other" }],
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
