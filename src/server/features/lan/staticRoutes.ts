// More -> Advanced -> Static Routing: the routes the user added (add, edit, remove) and the Deco's
// own routes, read-only. One gate job each on 0x4294, after guards.ts. Bodies: body.ts
// (docs/protocol/lan.md section 5).
//
// Live scripts call these services, never raw specs: the guards in guards.ts run here.
//
// ceiling: the add has no automatic undo, as for Port Forwarding (the id comes with the reply).
// The route name is sent and read back as plain text (M4, jobs 72-76); it is compared loosely only
// because a rename's read-back path is the item, not the name.

import {
  routeListReadSchema,
  systemRoutesReadSchema,
  type RouteAddRequest,
  type RouteEditRequest,
  type RouteFields,
  type StaticRoutesView,
} from "../../../shared/schemas/staticRoutes.ts";
import { sameValue } from "../../gate/verify.ts";
import { decodeText } from "../decode.ts";
import { refuse, type Started } from "../ipv6/ipv6.ts";
import { readMeta, tryGet, type Reads } from "../reads.ts";
import {
  routeAdd,
  routeAddFromItem,
  routeEdit,
  routeEditFromItem,
  routeRemove,
  type RouteBodyFields,
} from "./body.ts";
import { loadLanFacts, preflight, start, writeState, type Deps } from "./common.ts";
import { localHostIdentity, type HostSource } from "../clients/guard.ts";
import { checkStaticRoute } from "./guards.ts";

type Obj = Record<string, unknown>;
const AREA = "routes";
const LIST = "ROUTE_STATIC_LIST_GET";
const WATCHED = [LIST, "ROUTE_SYSTEM_LIST_GET"];
const idOf = (item: { id: string | number }) => String(item.id);

export async function loadStaticRoutes(reads: Reads): Promise<StaticRoutesView> {
  const [r, sys, facts] = await Promise.all([
    reads.get(LIST),
    tryGet(reads, "ROUTE_SYSTEM_LIST_GET"),
    loadLanFacts(reads),
  ]);
  const list = routeListReadSchema.parse(r.value);
  const system = sys ? systemRoutesReadSchema.safeParse(sys.value) : undefined;
  return {
    ...readMeta([r, sys, ...facts.results]),
    maxCount: list.max_count ?? null,
    lan: facts.lan,
    routes: list.route_static_list.map((x) => ({
      id: idOf(x),
      name: decodeText(x.name),
      ip: x.ip ?? "",
      mask: x.mask ?? "",
      gateway: x.gateway ?? "",
      interface: x.interface ?? "lan",
      enabled: x.enable !== false,
    })),
    system: system?.success
      ? system.data.route_system_list.map((x) => ({
          ip: x.ip,
          mask: x.mask,
          gateway: x.gateway,
          interface: x.interface ?? "",
        }))
      : null,
    writable: writeState("ROUTE_STATIC_ADD", "ROUTE_STATIC_MODIFY", "ROUTE_STATIC_REMOVE"),
  };
}

export type RouteDeps = Deps & { host?: HostSource };

async function prepare(deps: RouteDeps, fields: RouteAddRequest, selfId?: string, adding = false) {
  deps.reads.invalidate(...WATCHED);
  const [r, sys, facts] = await Promise.all([
    deps.reads.get(LIST),
    tryGet(deps.reads, "ROUTE_SYSTEM_LIST_GET"),
    loadLanFacts(deps.reads),
  ]);
  const list = routeListReadSchema.parse(r.value);
  const system = sys ? systemRoutesReadSchema.safeParse(sys.value) : undefined;
  if (!facts.lan) {
    return {
      refusal: refuse("conflict", "The Deco's LAN address could not be read.", "no_lan") as Started,
    };
  }
  const bad = checkStaticRoute({
    fields,
    confirm: fields.confirm,
    selfId,
    lan: facts.lan,
    system: system?.success ? system.data.route_system_list : null,
    wanAddrs: facts.wanAddrs,
    decoIps: facts.decoIps,
    hostIps: (deps.host ?? localHostIdentity)().ips,
    existing: list.route_static_list.map((x) => ({
      id: idOf(x),
      name: decodeText(x.name),
      ip: x.ip ?? "",
      mask: x.mask ?? "",
    })),
    addTo: adding
      ? { count: list.route_static_list.length, max: list.max_count ?? null }
      : undefined,
  });
  return bad
    ? { refusal: refuse("invalid", bad.message, bad.reason) as Started }
    : { list: list.route_static_list as Obj[] };
}

const send = (f: RouteFields): RouteBodyFields => ({
  name: f.name,
  ip: f.ip,
  mask: f.mask,
  gateway: f.gateway,
});
const keyPath = (id: string, key: string) => `route_static_list.[id=${id}].${key}`;
const nameMatches = (stored: unknown, name: string) =>
  typeof stored === "string" && (stored === name || decodeText(stored) === name);

export async function addStaticRoute(deps: RouteDeps, fields: RouteAddRequest): Promise<Started> {
  const off = preflight(deps, AREA);
  if (off) return off;
  const p = await prepare(deps, fields, undefined, true);
  if (p.refusal) return p.refusal;
  const f = send(fields);
  const count = p.list.length;
  return start(
    deps,
    {
      area: AREA,
      write: "ROUTE_STATIC_ADD",
      read: LIST,
      body: routeAdd(f),
      paths: ["route_static_list.#"],
      expected: { "route_static_list.#": count + 1 },
      expectedPaths: { read: LIST, values: { "route_static_list.#": count } },
      // No undo can be built before the write (see the ceiling above).
      disruptive: true,
      verify: (now) => {
        const list = routeListReadSchema.safeParse(now);
        if (!list.success) return "the route list could not be read back";
        return list.data.route_static_list.some(
          (x) =>
            x.ip === f.ip &&
            x.mask === f.mask &&
            x.gateway === f.gateway &&
            x.interface === "lan" &&
            nameMatches(x.name, f.name),
        )
          ? null
          : "the new route is not in the list as sent";
      },
      failureNote: "The new route may or may not exist: check Static Routing in the Deco app",
    },
    WATCHED,
  );
}

export async function editStaticRoute(deps: RouteDeps, req: RouteEditRequest): Promise<Started> {
  const off = preflight(deps, AREA);
  if (off) return off;
  const p = await prepare(deps, req, req.id);
  if (p.refusal) return p.refusal;
  const item = p.list.find((x) => String(x.id) === req.id);
  if (!item) return refuse("conflict", "That route is not in the Deco's list.", "not_found");
  const body = routeEdit(item, send(req));
  const params = body.params as Obj;
  const keys = ["ip", "mask", "gateway", "interface"];
  const nameSame = nameMatches(item.name, req.name);
  if (nameSame && keys.every((k) => sameValue(item[k], params[k]))) {
    return refuse("invalid", "Nothing was changed.", "unchanged");
  }
  const at = (k: string) => keyPath(req.id, k);
  return start(
    deps,
    {
      area: AREA,
      write: "ROUTE_STATIC_MODIFY",
      read: LIST,
      body,
      paths: keys.map(at),
      expected: Object.fromEntries(keys.map((k) => [at(k), params[k]])),
      allowNewKeys: true,
      expectedPaths: {
        read: LIST,
        values: Object.fromEntries(
          keys.filter((k) => item[k] !== undefined).map((k) => [at(k), item[k]]),
        ),
      },
      verify: (now) => {
        const list = routeListReadSchema.safeParse(now);
        const stored = list.success
          ? list.data.route_static_list.find((x) => idOf(x) === req.id)
          : undefined;
        return stored && nameMatches(stored.name, req.name)
          ? null
          : "the route's name is not as sent";
      },
      restore: (snap) => {
        const l = (snap as { route_static_list?: Obj[] }).route_static_list;
        return routeEditFromItem(l?.find((x) => String(x.id) === req.id) ?? item);
      },
    },
    WATCHED,
  );
}

export async function removeStaticRoute(deps: Deps, req: { id: string }): Promise<Started> {
  const off = preflight(deps, AREA);
  if (off) return off;
  deps.reads.invalidate(...WATCHED);
  const list = routeListReadSchema.parse((await deps.reads.get(LIST)).value);
  const item = list.route_static_list.find((x) => idOf(x) === req.id) as Obj | undefined;
  if (!item) return refuse("conflict", "That route is not in the Deco's list.", "not_found");
  const count = list.route_static_list.length;
  return start(
    deps,
    {
      area: AREA,
      write: "ROUTE_STATIC_REMOVE",
      read: LIST,
      body: routeRemove(req.id),
      paths: ["route_static_list.#"],
      expected: { "route_static_list.#": count - 1 },
      expectedPaths: { read: LIST, values: { "route_static_list.#": count } },
      verify: (now) => {
        const l = routeListReadSchema.safeParse(now);
        if (!l.success) return "the route list could not be read back";
        return l.data.route_static_list.some((x) => idOf(x) === req.id)
          ? "the route is still in the list"
          : null;
      },
      // Puts the route back as a new one (the Deco gives it a new id).
      restore: (snap) => {
        const l = (snap as { route_static_list?: Obj[] }).route_static_list;
        return routeAddFromItem(l?.find((x) => String(x.id) === req.id) ?? item);
      },
      restoreWrite: "ROUTE_STATIC_ADD",
    },
    WATCHED,
  );
}
