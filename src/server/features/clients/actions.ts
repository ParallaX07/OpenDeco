// Client writes: rename, device type, block, unblock and address reservations
// (isolation, Mesh Technology, Specified Connection and remove: settings.ts).
// Every one is a single gate job with a read-back (the entry selected by MAC,
// so a reordered list cannot fail it) and a restore body. Bodies:
// docs/protocol/clients.md. The block guard and reservation checks run first.
//
// ceiling: priority is shown read-only. Setting it needs QoS bandwidth set
// (BANDWIDTH_GET has_set_bandwidth), which is the QoS feature's write.

import { intToIpv4, ipv4ToInt } from "../../../shared/ipv4.ts";
import { macKey, parseMac } from "../../../shared/mac.ts";
import {
  blockedListResultSchema,
  reservationListResultSchema,
} from "../../../shared/schemas/routerReads.ts";
import type { Db } from "../../db/client.ts";
import { GateRefusedError } from "../../gate/policy.ts";
import type { Gate, WriteSpec } from "../../gate/jobs.ts";
import { deviceMetaRepo } from "../../repos/deviceMetaRepo.ts";
import type { Started } from "../ipv6/ipv6.ts";
import type { Reads } from "../reads.ts";
import {
  buildBlock,
  buildDeviceType,
  buildRename,
  buildReservationAdd,
  buildReservationEdit,
  buildReservationRemove,
  buildUnblock,
} from "./body.ts";
import {
  findBlocked,
  findClient,
  findReservation,
  loadContext,
  type ClientsContext,
} from "./context.ts";
import {
  addReservationGuard,
  blockGuard,
  changeGuard,
  checkReservationIp,
  localHostIdentity,
  reservationGuard,
  type HostSource,
} from "./guard.ts";

export type ActionDeps = {
  reads: Reads;
  // For the local "protected" flag the block guard reads.
  db: Db;
  // `preflight` lets a write be refused before the router is read at all.
  gate: Pick<Gate, "submit"> & Partial<Pick<Gate, "preflight">>;
  // The panel host's own MACs and IPs, read per request; the OS's by default.
  host?: HostSource;
  // The device-type, isolation, Mesh Technology, Specified Connection and remove
  // shapes are inferred (none has run on our M4). Only the live script, with the
  // user's go-ahead, sets this; no route does.
  verifiedShapes?: boolean;
};
// requesterMac: from the panel host's ARP table, when the socket address is there.
export type Who = { requesterIp: string | undefined; requesterMac?: string };

export const refuse = (kind: "invalid" | "conflict", error: string, reason: string): Started => ({
  ok: false,
  kind,
  error,
  reason,
});

function fromGate(err: unknown): Started {
  if (!(err instanceof GateRefusedError)) throw err;
  return refuse(err.reason === "unconfirmed" ? "invalid" : "conflict", err.message, err.reason);
}

// Refuses before any router read when the area is off or writes are stopped.
export function preflight(deps: ActionDeps, area: string): Started | undefined {
  try {
    deps.gate.preflight?.(area);
  } catch (err) {
    return fromGate(err);
  }
}

const WATCHED = [
  "CLIENT_LIST_GET",
  "BLOCKED_LIST_GET",
  "IP_RESERVATION_LIST_GET",
  "CLIENT_LEASE_GET",
  "CLIENT_ISOLATION_GET",
];

export function submit(deps: ActionDeps, spec: WriteSpec): Started {
  try {
    const s = deps.gate.submit(spec);
    const finished = s.finished
      .then((job) => [job])
      .finally(() => deps.reads.invalidate(...WATCHED));
    return { ok: true, jobId: s.jobId, jobIds: [s.jobId], warning: null, finished };
  } catch (err) {
    return fromGate(err);
  }
}

// The lists are read fresh before a write is built (the gate snapshots again).
export async function freshContext(deps: ActionDeps, who: Who) {
  deps.reads.invalidate(...WATCHED);
  return loadContext(deps.reads, {
    requesterIp: who.requesterIp,
    requesterMac: who.requesterMac,
    host: (deps.host ?? localHostIdentity)(),
  });
}

export const notFound = () =>
  refuse("conflict", "That device is not in the Deco's list.", "not_found");
const b64 = (s: string) => Buffer.from(s, "utf8").toString("base64");

// --- rename and device type (CLIENT_LIST_SET) ---

export const entryAt = (mac: string) => (snapshot: unknown) => {
  const list = (snapshot as { client_list?: { mac?: string }[] }).client_list ?? [];
  const entry = list.find((c) => c.mac === mac);
  if (!entry) throw new GateRefusedError("bad_spec", "the client is not in the snapshot");
  return entry as { mac: string; name?: string };
};

export async function renameClient(
  deps: ActionDeps,
  who: Who,
  // `nameB64` sends a recorded name exactly as the Deco read it (no trimming):
  // the live script's restore path only.
  req: { mac: string } & ({ name: string } | { nameB64: string }),
): Promise<Started> {
  const off = preflight(deps, "clients");
  if (off) return off;
  const ctx = await freshContext(deps, who);
  const entry = findClient(ctx, req.mac);
  if (!entry) return notFound();
  // The live rename only proved an entry with enable_priority false, remain_time 0.
  if (entry.enable_priority === true || entry.remain_time !== 0) {
    return refuse(
      "conflict",
      "Renaming a device with priority set is not supported yet.",
      "unverified_shape",
    );
  }
  if (entry.name === undefined) {
    return refuse("conflict", "The Deco did not report this device's name.", "unsupported");
  }
  const nameB64 = "nameB64" in req ? req.nameB64 : b64(req.name.trim());
  if (nameB64 === entry.name) return refuse("invalid", "That is already its name.", "unchanged");
  const at = `client_list.[mac=${entry.mac}].name`;
  return submit(deps, {
    area: "clients",
    write: "CLIENT_LIST_SET",
    read: "CLIENT_LIST_GET",
    body: buildRename(entry, nameB64),
    paths: [at],
    expected: { [at]: nameB64 },
    // The name is still the one the form showed.
    expectedPaths: { read: "CLIENT_LIST_GET", values: { [at]: entry.name } },
    // Puts the old name back. user_set_name_type stays true (write-only flag).
    restore: (snap) => {
      const old = entryAt(entry.mac)(snap);
      if (old.name === undefined) {
        throw new GateRefusedError("bad_spec", "the client has no name in the snapshot");
      }
      return buildRename(old, old.name);
    },
  });
}

export async function setClientType(
  deps: ActionDeps,
  who: Who,
  req: { mac: string; type: string },
  // `writeBack` is for the live script: it sends the current type again.
  opts: { writeBack?: boolean } = {},
): Promise<Started> {
  // ceiling: inferred shape (docs/protocol/clients.md section 2): refused until
  // the live script has run it on the M4 and the grade is promoted.
  if (!deps.verifiedShapes) {
    return refuse(
      "conflict",
      "Changing the device type is not supported yet: the Deco's format for it is unconfirmed.",
      "unverified_shape",
    );
  }
  const off = preflight(deps, "clients");
  if (off) return off;
  const ctx = await freshContext(deps, who);
  const entry = findClient(ctx, req.mac);
  if (!entry) return notFound();
  if (entry.client_type === undefined) {
    return refuse("conflict", "The Deco did not report this device's type.", "unsupported");
  }
  const why = changeGuard(
    { mac: entry.mac, ip: entry.online && entry.ip ? entry.ip : null },
    ctx.guard,
  );
  if (why) return refuse("conflict", why.message, why.reason);
  if (entry.client_type === req.type && !opts.writeBack)
    return refuse("invalid", "That is already its type.", "unchanged");
  const at = `client_list.[mac=${entry.mac}].client_type`;
  // The body echoes name, space_id and enable_priority: a side effect on any of
  // them must fail the verify (and restore), not pass unseen.
  const echoed = Object.fromEntries(
    (["name", "space_id", "enable_priority"] as const).flatMap((k) =>
      entry[k] === undefined ? [] : [[`client_list.[mac=${entry.mac}].${k}`, entry[k]]],
    ),
  );
  return submit(deps, {
    area: "clients",
    write: "CLIENT_LIST_SET",
    read: "CLIENT_LIST_GET",
    body: buildDeviceType(entry, req.type),
    paths: [at, ...Object.keys(echoed)],
    expected: { [at]: req.type, ...echoed },
    expectedPaths: { read: "CLIENT_LIST_GET", values: { [at]: entry.client_type } },
    restore: (snap) => {
      const old = entryAt(entry.mac)(snap) as { mac: string; client_type?: string };
      return buildDeviceType(old, old.client_type ?? entry.client_type!);
    },
  });
}

// --- block and unblock ---

export async function blockClient(
  deps: ActionDeps,
  who: Who,
  req: { mac: string },
): Promise<Started> {
  const off = preflight(deps, "clients");
  if (off) return off;
  const ctx = await freshContext(deps, who);
  const entry = findClient(ctx, req.mac);
  if (!entry) return notFound();
  // Sent exactly as read: no made-up name or type.
  if (entry.name === undefined || entry.client_type === undefined) {
    return refuse("conflict", "The Deco did not report this device's name or type.", "unsupported");
  }
  const why =
    findBlocked(ctx, entry.mac) !== undefined
      ? { reason: "already_blocked", message: "That device is already blocked." }
      : ctx.blockedMax !== null && ctx.blocked.length >= ctx.blockedMax
        ? { reason: "list_full", message: "The block list is full." }
        : blockGuard(
            {
              mac: entry.mac,
              ip: entry.online && entry.ip ? entry.ip : null,
              protected: deviceMetaRepo.isProtected(deps.db, entry.mac),
            },
            ctx.guard,
          );
  if (why) return refuse("conflict", why.message, why.reason);
  const sent = { name: entry.name, client_type: entry.client_type };
  return submit(deps, {
    area: "clients",
    write: "CLIENT_LIST_BLOCK",
    read: "BLOCKED_LIST_GET",
    body: buildBlock({ mac: entry.mac, ...sent }),
    // The count, so an unreadable MAC form still shows the write took (and the
    // restore runs); `verify` finds the entry by macKey.
    paths: ["client_list.#"],
    expected: { "client_list.#": ctx.blocked.length + 1 },
    expectedPaths: { read: "BLOCKED_LIST_GET", values: { "client_list.#": ctx.blocked.length } },
    verify: (now) => {
      const list = blockedListResultSchema.safeParse(now);
      if (!list.success) return "the block list could not be read back";
      const found = list.data.client_list.find((c) => macKey(c.mac) === macKey(entry.mac));
      if (!found) return "the device is not in the block list";
      if (found.mac !== entry.mac) return "applied under a different MAC form";
      if (found.name !== sent.name || found.client_type !== sent.client_type) {
        return "the block list holds a different name or type";
      }
      return null;
    },
    restore: () => buildUnblock(entry.mac),
    restoreWrite: "BLOCKED_LIST_UNBLOCK",
  });
}

export async function unblockClient(
  deps: ActionDeps,
  who: Who,
  req: { mac: string },
): Promise<Started> {
  const off = preflight(deps, "clients");
  if (off) return off;
  const ctx = await freshContext(deps, who);
  const entry = findBlocked(ctx, req.mac);
  if (!entry) return refuse("conflict", "That device is not blocked.", "not_found");
  const mac = entry.mac;
  // The restore blocks it again with the name and type as listed: without them
  // it could only invent values, so refuse before sending.
  if (entry.name === undefined || entry.client_type === undefined) {
    return refuse(
      "conflict",
      "The Deco did not report this device's name or type, so an unblock could not be undone.",
      "unsupported",
    );
  }
  const sent = { name: entry.name, client_type: entry.client_type };
  return submit(deps, {
    area: "clients",
    write: "BLOCKED_LIST_UNBLOCK",
    read: "BLOCKED_LIST_GET",
    body: buildUnblock(mac),
    paths: ["client_list.#"],
    expected: { "client_list.#": ctx.blocked.length - 1 },
    expectedPaths: { read: "BLOCKED_LIST_GET", values: { "client_list.#": ctx.blocked.length } },
    verify: (now) => {
      const list = blockedListResultSchema.safeParse(now);
      if (!list.success) return "the block list could not be read back";
      return list.data.client_list.some((c) => macKey(c.mac) === macKey(mac))
        ? "the device is still blocked"
        : null;
    },
    // Blocks it again, with the name and type as the list had them.
    restore: (snap) => {
      const list = (
        snap as { client_list?: { mac: string; name?: string; client_type?: string }[] }
      ).client_list;
      // The 0x4018 entry, which may outlive its 0x4012 one (deco-local's fallback).
      const e = list?.find((c) => c.mac === mac) ?? entry;
      return buildBlock({
        mac,
        name: e.name ?? sent.name,
        client_type: e.client_type ?? sent.client_type,
      });
    },
    restoreWrite: "CLIENT_LIST_BLOCK",
  });
}

// --- reservations ---

const reservationLength = (n: number) => ({
  read: "IP_RESERVATION_LIST_GET",
  values: { "reservation_list.#": n },
});

// Why `ip` cannot be reserved for `mac`; the normalised address when it can.
function checkIp(ctx: ClientsContext, mac: string, ip: string): { ip: string } | { error: string } {
  const parsed = ipv4ToInt(ip);
  if (parsed === null) return { error: "That is not an IPv4 address." };
  if (!ctx.lan) return { error: "The Deco's LAN address could not be read." };
  const norm = intToIpv4(parsed);
  const decoIps = new Set([...ctx.guard.nodes.ips, ...ctx.guard.gateways]);
  const error = checkReservationIp({
    ip: norm,
    mac: macKey(mac),
    lan: ctx.lan,
    pool: ctx.pool,
    leases: ctx.leases,
    reserved: ctx.reservations,
    inUse: ctx.clients.flatMap((c) => (c.online && c.ip ? [{ mac: c.mac, ip: c.ip }] : [])),
    decoIps,
  });
  return error ? { error } : { ip: norm };
}

export async function addReservation(
  deps: ActionDeps,
  who: Who,
  req: { mac: string; ip: string },
): Promise<Started> {
  const off = preflight(deps, "reservations");
  if (off) return off;
  const ctx = await freshContext(deps, who);
  // A listed client keeps the MAC as the Deco wrote it; a new one is sent as
  // uppercase hex with dashes, the M4's own format.
  const mac = findClient(ctx, req.mac)?.mac ?? parseMac(req.mac);
  if (!mac) return refuse("invalid", "That is not a MAC address.", "bad_mac");
  if (findReservation(ctx, mac)) {
    return refuse("conflict", "That device already has a reserved address.", "mac_reserved");
  }
  if (ctx.reservationsMax !== null && ctx.reservations.length >= ctx.reservationsMax) {
    return refuse("conflict", "The reservation list is full.", "list_full");
  }
  const checked = checkIp(ctx, mac, req.ip);
  if ("error" in checked) return refuse("invalid", checked.error, "bad_ip");
  const client = findClient(ctx, mac);
  const locked = addReservationGuard(
    { mac, ip: checked.ip },
    client?.online && client.ip ? client.ip : null,
    ctx.guard,
  );
  if (locked) return refuse("conflict", locked.message, locked.reason);
  return submit(deps, {
    area: "reservations",
    write: "IP_RESERVATION_LIST_ADD",
    read: "IP_RESERVATION_LIST_GET",
    body: buildReservationAdd(mac, checked.ip),
    // The count (see blockClient); `verify` finds the pair by macKey.
    paths: ["reservation_list.#"],
    expected: { "reservation_list.#": ctx.reservations.length + 1 },
    expectedPaths: reservationLength(ctx.reservations.length),
    verify: (now) => {
      const list = reservationListResultSchema.safeParse(now);
      if (!list.success) return "the reservation list could not be read back";
      const found = list.data.reservation_list.find((r) => macKey(r.mac) === macKey(mac));
      if (!found) return "the reservation is not in the list";
      if (found.mac !== mac) return "applied under a different MAC form";
      return found.ip === checked.ip ? null : "the reservation holds a different address";
    },
    restore: () => buildReservationRemove(mac),
    restoreWrite: "IP_RESERVATION_LIST_REMOVE",
  });
}

export async function editReservation(
  deps: ActionDeps,
  who: Who,
  req: { mac: string; ip: string },
): Promise<Started> {
  const off = preflight(deps, "reservations");
  if (off) return off;
  const ctx = await freshContext(deps, who);
  const current = findReservation(ctx, req.mac);
  if (!current) return refuse("conflict", "That device has no reserved address.", "not_found");
  const locked = reservationGuard(current, ctx.guard);
  if (locked) return refuse("conflict", locked.message, locked.reason);
  const checked = checkIp(ctx, current.mac, req.ip);
  if ("error" in checked) return refuse("invalid", checked.error, "bad_ip");
  if (checked.ip === current.ip)
    return refuse("invalid", "That is already its address.", "unchanged");
  const { mac } = current;
  const at = `reservation_list.[mac=${mac}].ip`;
  return submit(deps, {
    area: "reservations",
    write: "IP_RESERVATION_MODIFY",
    read: "IP_RESERVATION_LIST_GET",
    // The MAC stays: only the address changes.
    body: buildReservationEdit(current, { mac, ip: checked.ip }),
    paths: [at],
    expected: { [at]: checked.ip },
    expectedPaths: { read: "IP_RESERVATION_LIST_GET", values: { [at]: current.ip } },
    restore: (snap) => {
      const list = (snap as { reservation_list?: { mac: string; ip: string }[] }).reservation_list;
      const old = list?.find((r) => r.mac === mac) ?? current;
      return buildReservationEdit({ mac, ip: checked.ip }, old);
    },
  });
}

export async function removeReservation(
  deps: ActionDeps,
  who: Who,
  req: { mac: string },
): Promise<Started> {
  const off = preflight(deps, "reservations");
  if (off) return off;
  const ctx = await freshContext(deps, who);
  const current = findReservation(ctx, req.mac);
  if (!current) return refuse("conflict", "That device has no reserved address.", "not_found");
  const locked = reservationGuard(current, ctx.guard);
  if (locked) return refuse("conflict", locked.message, locked.reason);
  const { mac } = current;
  return submit(deps, {
    area: "reservations",
    write: "IP_RESERVATION_LIST_REMOVE",
    read: "IP_RESERVATION_LIST_GET",
    body: buildReservationRemove(mac),
    paths: ["reservation_list.#"],
    expected: { "reservation_list.#": ctx.reservations.length - 1 },
    expectedPaths: reservationLength(ctx.reservations.length),
    verify: (now) => {
      const list = reservationListResultSchema.safeParse(now);
      if (!list.success) return "the reservation list could not be read back";
      return list.data.reservation_list.some((r) => macKey(r.mac) === macKey(mac))
        ? "the reservation is still in the list"
        : null;
    },
    restore: (snap) => {
      const list = (snap as { reservation_list?: { mac: string; ip: string }[] }).reservation_list;
      const old = list?.find((r) => r.mac === mac) ?? current;
      return buildReservationAdd(old.mac, old.ip);
    },
    restoreWrite: "IP_RESERVATION_LIST_ADD",
  });
}
