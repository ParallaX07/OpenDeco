// Client settings beyond the name: Device Isolation (per client and global), Mesh Technology,
// Specified Connection and removing offline clients (docs/protocol/clients.md sections 9-13).
// One gate job each. A shape below m4-verified (gate/clientBody.ts) is shown read-only and the
// gate refuses it too.

import { macKey } from "../../../shared/mac.ts";
import {
  ISOLATION_LIST_REASON,
  ISOLATION_OFF_REASON,
  LINK_BAND_LABELS,
  LINK_UNTRIED_REASON,
  REMOVE_ALL_CONFIRM,
  type ClearAllView,
  type ClientIsolationView,
  type ClientSettings,
  type LinkBand,
  type LinkPriorityRequest,
  type PriorityRequest,
  PRIORITY_OFF_FIRST,
  PRIORITY_TESTED_SECONDS,
  PRIORITY_UNTESTED,
} from "../../../shared/schemas/clients.ts";
import { deviceListResultSchema } from "../../../shared/schemas/deviceList.ts";
import { NOT_VERIFIED_HINT } from "../../../shared/schemas/hints.ts";
import {
  clientIsolationResultSchema,
  clientListResultSchema,
} from "../../../shared/schemas/routerReads.ts";
import {
  CLIENT_REMOVE_GRADES,
  CLIENT_SHAPE_GRADES,
  isPin,
  linkTried,
  usedNow,
  type ClientShape,
  type LinkPriority,
  type RemoveShape,
  priorityLapsed,
  priorityShape,
} from "../../gate/clientBody.ts";
import { sameValue } from "../../gate/verify.ts";
import { decodeText, nodeName } from "../decode.ts";
import type { Started } from "../ipv6/ipv6.ts";
import { writeState } from "../lan/common.ts";
import { readMeta, tryGet, type Reads } from "../reads.ts";
import { deviceMetaRepo } from "../../repos/deviceMetaRepo.ts";
import {
  entryAt,
  freshContext,
  notFound,
  preflight,
  refuse,
  submit,
  type ActionDeps,
  type Who,
} from "./actions.ts";
import {
  buildGlobalIsolation,
  buildIsolation,
  buildLink,
  buildMesh,
  buildPriority,
  buildRemove,
} from "./body.ts";
import {
  findBlocked,
  findClient,
  findReservation,
  type ClientEntry,
  type ClientsContext,
} from "./context.ts";
import { blockGuard, changeGuard, type Refusal } from "./guard.ts";

type Setting = { ok: boolean; reason: string | null };
const OK: Setting = { ok: true, reason: null };
const not = (reason: string): Setting => ({ ok: false, reason });

const verified = (shape: ClientShape) => CLIENT_SHAPE_GRADES[shape] === "m4-verified";
const shapeState = (shape: ClientShape): Setting => (verified(shape) ? OK : not(NOT_VERIFIED_HINT));
const unverified = () =>
  refuse(
    "conflict",
    "This change is not supported yet: the Deco's format for it is unconfirmed.",
    "unverified_shape",
  );
const unsupported = (what: string) =>
  refuse("conflict", `The Deco did not report this device's ${what}.`, "unsupported");

// Both the opcode's grade and the grade of that many entries.
const removeState = (shape: RemoveShape): Setting => {
  const entry = writeState("CLIENT_LIST_REMOVE");
  return entry.ok && CLIENT_REMOVE_GRADES[shape] !== "m4-verified" ? not(NOT_VERIFIED_HINT) : entry;
};

const ipOf = (e: ClientEntry) => (e.online && e.ip ? e.ip : null);
const guardOf = (ctx: ClientsContext, e: ClientEntry) =>
  changeGuard({ mac: e.mac, ip: ipOf(e) }, ctx.guard);
const nameOf = (e: ClientEntry) => decodeText(e.name) || e.mac;

// The entry's keys that must read back unchanged after a write with user_set_name_type false.
function untouched(entry: ClientEntry, keys: readonly (keyof ClientEntry)[]) {
  return Object.fromEntries(
    keys.flatMap((k) =>
      entry[k] === undefined ? [] : [[`client_list.[mac=${entry.mac}].${k}`, entry[k]]],
    ),
  );
}

type Unsent = { reason: string; message: string };
const priorityOn = () => refuse("conflict", PRIORITY_OFF_FIRST, "priority_on");
const OFFLINE_ONLY = { reason: "offline", message: "Only a connected device can be changed." };

async function isolationOn(reads: Reads): Promise<boolean> {
  return clientIsolationResultSchema.parse((await reads.get("CLIENT_ISOLATION_GET")).value).enable;
}

// Isolating cuts the device off from the others, so it has the block guards. Taking it off the list
// only gives access back: any listed device, while the switch is on (off, the Deco ignores it).
function isolateRefusal(
  db: ActionDeps["db"],
  ctx: ClientsContext,
  e: ClientEntry,
): Refusal | Unsent | null {
  const guard = blockGuard(
    { mac: e.mac, ip: ipOf(e), protected: deviceMetaRepo.isProtected(db, e.mac) },
    ctx.guard,
  );
  // The app offers it for a connected device only, and the read-back needs it online.
  return guard ?? (e.online === true ? null : OFFLINE_ONLY);
}

// One per-client on/off setting: the shape's builder, its key and the keys the read must hold.
async function setSwitch(
  deps: ActionDeps,
  who: Who,
  req: { mac: string; enabled: boolean },
  opts: { writeBack?: boolean },
  s: {
    shape: "mesh" | "isolation";
    key: "client_mesh" | "enable_isolation";
    needs: readonly (keyof ClientEntry)[];
    build: typeof buildMesh;
    failureNote: string;
    // Why this device may not be changed to `enabled`; null when it may.
    refusal: (ctx: ClientsContext, entry: ClientEntry) => Promise<Refusal | Unsent | null>;
    // false: a failed check is never undone by itself (the undo would isolate the device again).
    undo: boolean;
  },
): Promise<Started> {
  if (!deps.verifiedShapes && !verified(s.shape)) return unverified();
  const off = preflight(deps, "clients");
  if (off) return off;
  const ctx = await freshContext(deps, who);
  const entry = findClient(ctx, req.mac);
  if (!entry) return notFound();
  if (entry.enable_priority === true) return priorityOn();
  const why = await s.refusal(ctx, entry);
  if (why) return refuse("conflict", why.message, why.reason);
  const current = entry[s.key];
  if (typeof current !== "boolean") return unsupported("setting");
  // Sent exactly as read: no made-up priority values or space.
  const missing = s.needs.find((k) => entry[k] === undefined);
  if (missing) return unsupported(missing.replaceAll("_", " "));
  if (current === req.enabled && !opts.writeBack) {
    return refuse("invalid", "It is already set to that.", "unchanged");
  }
  const at = `client_list.[mac=${entry.mac}].${s.key}`;
  const same = untouched(entry, ["name", "space_id", "enable_priority", "remain_time"]);
  return submit(deps, {
    area: "clients",
    write: "CLIENT_LIST_SET",
    read: "CLIENT_LIST_GET",
    body: s.build(entry, req.enabled),
    paths: [at, ...Object.keys(same)],
    expected: { [at]: req.enabled, ...same },
    expectedPaths: { read: "CLIENT_LIST_GET", values: { [at]: current } },
    ...(s.undo
      ? { restore: (snap) => s.build(entryAt(entry.mac)(snap) as ClientEntry, current) }
      : { disruptive: true }),
    failureNote: s.failureNote,
  });
}

const ISOLATION_KEYS = ["enable_priority", "remain_time", "space_id"] as const;

export const setClientIsolation = (
  deps: ActionDeps,
  who: Who,
  req: { mac: string; enabled: boolean },
  opts: { writeBack?: boolean } = {},
) =>
  setSwitch(deps, who, req, opts, {
    shape: "isolation",
    key: "enable_isolation",
    needs: ISOLATION_KEYS,
    build: buildIsolation,
    failureNote: "Check Device Isolation and the device's name in the Deco app",
    refusal: async (ctx, entry) => {
      if (!(await isolationOn(deps.reads))) {
        return { reason: "isolation_off", message: ISOLATION_OFF_REASON };
      }
      return req.enabled ? isolateRefusal(deps.db, ctx, entry) : null;
    },
    undo: req.enabled,
  });

export const setClientMesh = (
  deps: ActionDeps,
  who: Who,
  req: { mac: string; enabled: boolean },
  opts: { writeBack?: boolean } = {},
) =>
  setSwitch(deps, who, req, opts, {
    shape: "mesh",
    key: "client_mesh",
    needs: [...ISOLATION_KEYS, "name", "client_type", "owner_id"],
    build: buildMesh,
    failureNote: "Check Mesh Technology and the device's name in the Deco app",
    refusal: async (ctx, entry) =>
      guardOf(ctx, entry) ?? (entry.online === true ? null : OFFLINE_ONLY),
    undo: true,
  });

// --- High Priority ---

const QOS_FIRST = "Turn QoS on and set its bandwidth in the Deco app first.";

export async function setPriority(
  deps: ActionDeps,
  who: Who,
  req: PriorityRequest & { mac: string },
): Promise<Started> {
  if (!deps.verifiedShapes && !verified("priority")) return unverified();
  const off = preflight(deps, "clients");
  if (off) return off;
  const ctx = await freshContext(deps, who);
  const entry = findClient(ctx, req.mac);
  if (!entry) return notFound();
  const current = entry.enable_priority;
  if (typeof current !== "boolean") return unsupported("priority");
  const missing = (["client_type", "space_id"] as const).find((k) => entry[k] === undefined);
  if (missing) return unsupported(missing.replaceAll("_", " "));
  const on = req.seconds !== null;
  const seconds = req.seconds ?? -1;
  if (!deps.verifiedShapes && !verified(priorityShape(on, seconds))) {
    return refuse("conflict", PRIORITY_UNTESTED, "unverified_shape");
  }
  // Never turns QoS on by itself.
  if (on && ctx.qosReady !== true) return refuse("conflict", QOS_FIRST, "qos_off");
  // A timed priority may always be restarted.
  if (current === on && (!on || (seconds === -1 && entry.remain_time === -1))) {
    return refuse("invalid", "It is already set to that.", "unchanged");
  }
  const count = ctx.clients.filter((c) => c.enable_priority === true).length;
  if (on && !current && ctx.priorityCountMax !== null && count >= ctx.priorityCountMax) {
    return refuse(
      "conflict",
      `${ctx.priorityCountMax} devices already have High Priority.`,
      "full",
    );
  }
  const at = `client_list.[mac=${entry.mac}].enable_priority`;
  const same = untouched(entry, ["name", "space_id", "client_type"]);
  return submit(deps, {
    area: "clients",
    write: "CLIENT_LIST_SET",
    read: "CLIENT_LIST_GET",
    body: buildPriority(entry, on, seconds),
    paths: [at, ...Object.keys(same)],
    expected: { [at]: on, ...same },
    expectedPaths: { read: "CLIENT_LIST_GET", values: { [at]: current } },
    // A timed one counts down, so it is checked as a range.
    verify: (value: unknown) => {
      if (!on) return null;
      const list = clientListResultSchema.parse(value).client_list;
      const left = list.find((c) => c.mac === entry.mac)?.remain_time;
      const ok = seconds === -1 ? left === -1 : left !== undefined && left > 0 && left <= seconds;
      return ok ? null : "read-back of the priority time did not match";
    },
    restore: (snap) => {
      const was = entryAt(entry.mac)(snap) as ClientEntry;
      const wasOn = was.enable_priority === true && !priorityLapsed(was);
      // Only the tried times are ever sent: a priority that was on comes back for one hour.
      return buildPriority(was, wasOn, wasOn ? PRIORITY_TESTED_SECONDS : -1);
    },
    failureNote: "Check the device's High Priority and its time left in the Deco app",
  });
}

// --- Specified Connection ---

const linkOf = (node: string | null, band: LinkBand | null): LinkPriority => ({
  band_auto: band === null,
  ...(band !== null && { band: [band] }),
  device_auto: node === null,
  ...(node !== null && { device_id: node }),
});

export async function setLinkPriority(
  deps: ActionDeps,
  who: Who,
  req: LinkPriorityRequest & { mac: string },
  opts: { writeBack?: boolean } = {},
): Promise<Started> {
  if (!deps.verifiedShapes && !verified("link")) return unverified();
  const off = preflight(deps, "clients");
  if (off) return off;
  const ctx = await freshContext(deps, who);
  const entry = findClient(ctx, req.mac);
  if (!entry) return notFound();
  if (entry.enable_priority === true) return priorityOn();
  const current = entry.link_priority as LinkPriority | undefined;
  if (!current) return unsupported("Specified Connection");
  if (entry.name === undefined) return unsupported("name");
  const next = linkOf(req.node, req.band);
  // Going back to Auto is always allowed: it can only free a device.
  if (isPin(next)) {
    const why = guardOf(ctx, entry);
    if (why) return refuse("conflict", why.message, why.reason);
    deps.reads.invalidate("DEVICE_LIST_GET", "WIRELESS_GET");
    const links = await loadLinkChoices(deps.reads);
    if (req.node !== null && !links.nodes.some((n) => n.id === req.node)) {
      return refuse("conflict", "That Deco is not connected.", "offline");
    }
    if (req.band !== null && !links.bands.includes(req.band)) {
      return refuse("conflict", `The ${LINK_BAND_LABELS[req.band]} band is off.`, "band_off");
    }
  }
  if (sameValue(next, current) && !opts.writeBack) {
    return refuse("invalid", "It is already set to that.", "unchanged");
  }
  if (!deps.verifiedShapes && !linkTried(next, entry)) {
    return refuse("conflict", LINK_UNTRIED_REASON, "unverified_shape");
  }
  const at = `client_list.[mac=${entry.mac}].link_priority`;
  // The body is the whole entry: a change to any of these must not pass unseen.
  const same = untouched(entry, [
    "name",
    "enable_isolation",
    "client_mesh",
    "enable_priority",
    "space_id",
    "owner_id",
    "client_type",
    "interface",
    "remain_time",
  ]);
  return submit(deps, {
    area: "clients",
    write: "CLIENT_LIST_SET",
    read: "CLIENT_LIST_GET",
    body: buildLink(entry, next),
    paths: [at, ...Object.keys(same)],
    expected: { [at]: next, ...same },
    expectedPaths: { read: "CLIENT_LIST_GET", values: { [at]: current } },
    // A pin can keep the device off Wi-Fi: never undone or repeated on its own.
    disruptive: true,
    confirm: req.confirm,
    failureNote:
      "Check Specified Connection in the Deco app and set it to Auto if the device cannot join",
  });
}

export async function loadLinkChoices(reads: Reads) {
  const [devices, wireless] = await Promise.all([
    tryGet(reads, "DEVICE_LIST_GET"),
    tryGet(reads, "WIRELESS_GET"),
  ]);
  const list = devices ? deviceListResultSchema.safeParse(devices.value) : undefined;
  const bands = wireless?.value as
    | Record<string, { host?: { enable?: boolean } } | undefined>
    | undefined;
  return {
    nodes: (list?.success ? list.data.device_list : [])
      .filter((n) => n.group_status === "connected" && n.device_id)
      .map((n) => ({
        id: n.device_id!,
        name: nodeName(n.nickname, n.custom_nickname) || n.device_id!,
      })),
    bands: (
      [
        ["band2_4", "band2_4"],
        ["band5", "band5_1"],
      ] as const
    ).flatMap(([band, key]) => (bands?.[key]?.host?.enable === true ? [band] : [])),
  };
}
export type LinkChoices = Awaited<ReturnType<typeof loadLinkChoices>>;

// --- global Device Isolation ---

// null: the switch could not be read.
export async function readIsolationSwitch(reads: Reads): Promise<boolean | null> {
  const got = await tryGet(reads, "CLIENT_ISOLATION_GET");
  const parsed = got ? clientIsolationResultSchema.safeParse(got.value) : undefined;
  return parsed?.success ? parsed.data.enable : null;
}

const flagged = (list: readonly ClientEntry[]) => list.filter((c) => c.enable_isolation === true);

// Why the switch may not be turned on: it has only been tried with an empty list.
function listProblem(ctx: Pick<ClientsContext, "clients">): string | null {
  const on = flagged(ctx.clients);
  if (on.length > 0) {
    return `On the list: ${on.map(nameOf).join(", ")}. ${ISOLATION_LIST_REASON}`;
  }
  return ctx.clients.every((c) => c.enable_isolation === false)
    ? null
    : "The Deco did not report isolation for every device: turn it on in the Deco app.";
}

export async function setGlobalIsolation(
  deps: ActionDeps,
  who: Who,
  req: { enabled: boolean },
  opts: { writeBack?: boolean } = {},
): Promise<Started> {
  if (!deps.verifiedShapes && !writeState("CLIENT_ISOLATION_SET").ok) return unverified();
  const off = preflight(deps, "clients");
  if (off) return off;
  const ctx = await freshContext(deps, who);
  const { enable } = clientIsolationResultSchema.parse(
    (await deps.reads.get("CLIENT_ISOLATION_GET")).value,
  );
  if (enable === req.enabled && !opts.writeBack) {
    return refuse("invalid", "It is already set to that.", "unchanged");
  }
  const why = req.enabled ? listProblem(ctx) : null;
  if (why) return refuse("conflict", why, "isolation_list");
  return submit(deps, {
    area: "clients",
    write: "CLIENT_ISOLATION_SET",
    read: "CLIENT_ISOLATION_GET",
    body: buildGlobalIsolation(req.enabled),
    paths: ["enable"],
    expectedPaths: { read: "CLIENT_ISOLATION_GET", values: { enable } },
    // Turning it off is never undone by itself: that would isolate the listed devices again.
    ...(req.enabled && !enable
      ? {
          precondition: {
            read: "CLIENT_LIST_GET",
            check: (value: unknown) =>
              flagged(clientListResultSchema.parse(value).client_list).length === 0
                ? null
                : "the isolation list changed",
          },
          restore: () => buildGlobalIsolation(false),
        }
      : { disruptive: true }),
  });
}

// --- remove offline clients ---

// Why a listed client may not be removed; null when it may.
function removeRefusal(ctx: ClientsContext, e: ClientEntry) {
  if (e.online !== false) return { reason: "online", message: "Only an offline device." };
  if (findBlocked(ctx, e.mac)) return { reason: "blocked", message: "It is in the block list." };
  if (findReservation(ctx, e.mac)) {
    return { reason: "reserved", message: "It has a reserved IP address." };
  }
  return guardOf(ctx, e);
}
const removable = (ctx: ClientsContext) => ctx.clients.filter((c) => !removeRefusal(ctx, c));

const submitRemove = (deps: ActionDeps, macs: string[], confirm?: string) =>
  submit(deps, {
    area: "clients",
    write: "CLIENT_LIST_REMOVE",
    read: "CLIENT_LIST_GET",
    body: buildRemove(macs),
    // Nothing can put an entry back, so there is no path to compare and no restore: the gate
    // checks that they are gone and that the other lists are unchanged.
    paths: [],
    confirm,
  });

export async function removeClient(
  deps: ActionDeps,
  who: Who,
  req: { mac: string },
): Promise<Started> {
  if (!deps.verifiedShapes && !removeState("one").ok) return unverified();
  const off = preflight(deps, "clients");
  if (off) return off;
  const ctx = await freshContext(deps, who);
  const entry = ctx.clients.find((c) => macKey(c.mac) === macKey(req.mac));
  if (!entry) return notFound();
  const why = removeRefusal(ctx, entry);
  if (why) return refuse("conflict", why.message, why.reason);
  return submitRemove(deps, [entry.mac]);
}

export async function clearOfflineClients(
  deps: ActionDeps,
  who: Who,
  req: { confirm: string },
): Promise<Started> {
  if (!deps.verifiedShapes && !removeState("many").ok) return unverified();
  const off = preflight(deps, "clients");
  if (off) return off;
  if (req.confirm !== REMOVE_ALL_CONFIRM) {
    return refuse("invalid", `Type "${REMOVE_ALL_CONFIRM}" to confirm.`, "unconfirmed");
  }
  // Built here from a fresh read, never from the browser's list.
  const macs = removable(await freshContext(deps, who)).map((c) => c.mac);
  if (macs.length === 0) return refuse("conflict", "No offline device can be removed.", "empty");
  return submitRemove(deps, macs, req.confirm);
}

// --- what the screens show ---

export function priorityState(ctx: ClientsContext, e: ClientEntry | undefined) {
  const graded = shapeState("priority");
  const known =
    typeof e?.enable_priority === "boolean" &&
    e.client_type !== undefined &&
    e.space_id !== undefined;
  const base = !graded.ok
    ? graded
    : known
      ? OK
      : not("The Deco did not report this device's priority.");
  return {
    off: base,
    writable: !base.ok ? base : ctx.qosReady === true ? OK : not(QOS_FIRST),
  };
}

function isolationState(
  ctx: ClientsContext,
  e: ClientEntry,
  iso: { on: boolean | null; protected: boolean },
): Setting {
  const graded = shapeState("isolation");
  if (!graded.ok) return graded;
  if (iso.on === null) return not("Device Isolation could not be read.");
  if (e.enable_priority === true) return not(PRIORITY_OFF_FIRST);
  if (!iso.on) {
    return not(
      e.enable_isolation === true
        ? "Device Isolation is off, so this does nothing now. Clear the list in the Deco app."
        : ISOLATION_OFF_REASON,
    );
  }
  if (e.enable_isolation === true) return OK;
  const guard = blockGuard({ mac: e.mac, ip: ipOf(e), protected: iso.protected }, ctx.guard);
  return guard ? not(guard.message) : e.online === true ? OK : not(OFFLINE_ONLY.message);
}

export function clientSettings(
  ctx: ClientsContext,
  mac: string,
  links: LinkChoices,
  // Device Isolation: the switch as read (null: unreadable), and the panel's Protected mark.
  iso: { on: boolean | null; protected: boolean },
): ClientSettings {
  const e = findClient(ctx, mac);
  if (!e) {
    return {
      type: { value: null, writable: not("The Deco did not report this device.") },
      mesh: null,
      isolation: null,
      link: null,
      remove: null,
    };
  }
  const guard = guardOf(ctx, e);
  const state = (shape: ClientShape, needsOnline: boolean): Setting => {
    const graded = shapeState(shape);
    if (!graded.ok) return graded;
    if (guard) return not(guard.message);
    if (e.enable_priority === true) return not(PRIORITY_OFF_FIRST);
    return needsOnline && e.online !== true ? not("Only for a connected device.") : OK;
  };
  const pin = e.link_priority as LinkPriority | undefined;
  const why = removeRefusal(ctx, e);
  const removal = removeState("one");
  return {
    type: { value: e.client_type ?? null, writable: state("type", false) },
    mesh:
      typeof e.client_mesh === "boolean"
        ? { enabled: e.client_mesh, writable: state("mesh", true) }
        : null,
    isolation:
      typeof e.enable_isolation === "boolean"
        ? { enabled: e.enable_isolation, writable: isolationState(ctx, e, iso) }
        : null,
    link: pin
      ? {
          node: pin.device_auto ? null : (pin.device_id ?? null),
          band: pin.band_auto ? null : ((pin.band?.[0] as LinkBand | undefined) ?? null),
          ...links,
          current: usedNow(e),
          // A pin only goes to where the device is now.
          writable:
            state("link", false).ok && !usedNow(e)
              ? not("Only for a connected device.")
              : state("link", false),
          auto: e.enable_priority === true ? not(PRIORITY_OFF_FIRST) : shapeState("link"),
        }
      : null,
    remove: e.online === false ? (!removal.ok ? removal : why ? not(why.message) : OK) : null,
  };
}

export async function loadIsolation(reads: Reads): Promise<ClientIsolationView> {
  const [list, r] = await Promise.all([
    reads.get("CLIENT_LIST_GET"),
    reads.get("CLIENT_ISOLATION_GET"),
  ]);
  const clients = clientListResultSchema.parse(list.value).client_list;
  const { enable } = clientIsolationResultSchema.parse(r.value);
  const global = writeState("CLIENT_ISOLATION_SET");
  const blocker = listProblem({ clients });
  return {
    ...readMeta([list, r]),
    enabled: enable,
    devices: flagged(clients).map((c) => ({
      mac: c.mac,
      name: nameOf(c),
      online: c.online === true,
      removeReason: c.enable_priority === true ? PRIORITY_OFF_FIRST : null,
    })),
    writable: !global.ok ? global : blocker ? not(blocker) : OK,
    off: global,
  };
}

export function clearAllView(ctx: ClientsContext): ClearAllView {
  const removal = removeState("many");
  const count = removable(ctx).length;
  return {
    ...ctx.meta,
    count,
    writable: !removal.ok ? removal : count ? OK : not("No offline device can be removed."),
  };
}
