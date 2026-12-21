// More -> Advanced -> NAT Forwarding -> Port Forwarding: the rule list and its add, edit and delete.
// Each is one gate job on the list read (0x40B0), checked by guards.ts first. Bodies: body.ts
// (docs/protocol/lan.md section 1). The panel targets an IP only: the app's combined
// forward-plus-reservation flow is not copied (amendment 2026-12-21).
//
// Live scripts call these services, never raw specs: the guards in guards.ts run here.
//
// ceiling: an add is a disruptive-class job for the gate (no automatic undo): the new rule's id is
// only known after the Deco answers, so no restore body can be built before the write. A failed
// read-back stops writes instead. Revisit if the gate learns to build an undo from the reply.

import {
  PF_DEFAULT_MAX,
  parsePorts,
  pfListReadSchema,
  portText,
  type PfEditRequest,
  type PfFields,
  type PortForwardingView,
} from "../../../shared/schemas/portForwarding.ts";
import { decodeText } from "../decode.ts";
import { localHostIdentity, type HostSource } from "../clients/guard.ts";
import { readMeta, type Reads } from "../reads.ts";
import { refuse, type Started } from "../ipv6/ipv6.ts";
import { sameValue } from "../../gate/verify.ts";
import {
  pfAdd,
  pfAddFromItem,
  pfDelete,
  pfEdit,
  pfEditFromItem,
  type PfBodyFields,
} from "./body.ts";
import { loadLanFacts, preflight, start, writeState, type Deps } from "./common.ts";
import { checkPortForward } from "./guards.ts";

type Obj = Record<string, unknown>;
export type PfDeps = Deps & { host?: HostSource; panelPort: number };

const AREA = "nat";
const LIST = "PORT_FORWARDING_LIST_GET";
const WATCHED = [LIST];
const idOf = (item: { port_forwarding_id: string | number }) => String(item.port_forwarding_id);
const text = (v: string | number | undefined) => (v === undefined ? "" : String(v));

export async function loadPortForwarding(reads: Reads): Promise<PortForwardingView> {
  const [r, facts] = await Promise.all([reads.get(LIST), loadLanFacts(reads)]);
  const list = pfListReadSchema.parse(r.value);
  return {
    ...readMeta([r, ...facts.results]),
    maxCount: list.port_forwarding_list_max_count ?? PF_DEFAULT_MAX,
    lan: facts.lan,
    rules: list.port_forwarding_list.map((x) => ({
      id: idOf(x),
      name: decodeText(x.service_name),
      protocol: x.protocol ?? "all",
      externalPort: text(x.external_port),
      internalIp: x.internal_ip ?? "",
      internalPort: text(x.internal_port),
    })),
    writable: writeState("PORT_FORWARDING_ADD", "PORT_FORWARDING_MODIFY", "PORT_FORWARDING_DELETE"),
  };
}

// The fields as they are sent: ports normalised ("5-5" -> "5"), the internal port filled in.
function sendable(f: PfFields): PfBodyFields {
  const ext = portText(parsePorts(f.externalPort)!);
  return {
    name: f.name,
    protocol: f.protocol,
    externalPort: ext,
    internalIp: f.internalIp,
    internalPort: f.internalPort === "" ? ext : portText(parsePorts(f.internalPort)!),
  };
}

// Reads the list and the Deco's addresses fresh, then runs the guards.
async function prepare(deps: PfDeps, fields: PfFields, selfId?: string, adding = false) {
  deps.reads.invalidate(...WATCHED);
  const [r, facts] = await Promise.all([deps.reads.get(LIST), loadLanFacts(deps.reads)]);
  const list = pfListReadSchema.parse(r.value);
  if (!facts.known) {
    return {
      refusal: refuse("conflict", "The Deco's addresses could not be read.", "no_lan") as Started,
    };
  }
  const bad = checkPortForward({
    fields,
    selfId,
    lan: facts.lan,
    decoIps: facts.decoIps,
    hostIps: (deps.host ?? localHostIdentity)().ips,
    panelPort: deps.panelPort,
    existing: list.port_forwarding_list.map((x) => ({
      id: idOf(x),
      protocol: x.protocol ?? "all",
      external: parsePorts(text(x.external_port)),
    })),
    addTo: adding
      ? {
          count: list.port_forwarding_list.length,
          max: list.port_forwarding_list_max_count ?? PF_DEFAULT_MAX,
        }
      : undefined,
  });
  return bad
    ? { refusal: refuse("invalid", bad.message, bad.reason) as Started }
    : { list: list.port_forwarding_list as Obj[] };
}

const keyPath = (id: string, key: string) =>
  `port_forwarding_list.[port_forwarding_id=${id}].${key}`;

export async function addPortForward(deps: PfDeps, fields: PfFields): Promise<Started> {
  const off = preflight(deps, AREA);
  if (off) return off;
  const p = await prepare(deps, fields, undefined, true);
  if (p.refusal) return p.refusal;
  const f = sendable(fields);
  const count = p.list.length;
  return start(
    deps,
    {
      area: AREA,
      write: "PORT_FORWARDING_ADD",
      read: LIST,
      body: pfAdd(f),
      // The count: the id is the Deco's. `verify` finds the rule by its fields.
      paths: ["port_forwarding_list.#"],
      expected: { "port_forwarding_list.#": count + 1 },
      expectedPaths: { read: LIST, values: { "port_forwarding_list.#": count } },
      // No undo can be built before the write (see the ceiling above).
      disruptive: true,
      verify: (now) => {
        const list = pfListReadSchema.safeParse(now);
        if (!list.success) return "the rule list could not be read back";
        return list.data.port_forwarding_list.some((x) => matches(x, f))
          ? null
          : "the new rule is not in the list as sent";
      },
      failureNote: "The new rule may or may not exist: check Port Forwarding in the Deco app",
    },
    WATCHED,
  );
}

function matches(item: Obj, f: PfBodyFields): boolean {
  return (
    decodeText(item.service_name as string | undefined) === f.name &&
    item.protocol === f.protocol &&
    text(item.external_port as string | number | undefined) === f.externalPort &&
    item.internal_ip === f.internalIp &&
    text(item.internal_port as string | number | undefined) === f.internalPort
  );
}

export async function editPortForward(deps: PfDeps, req: PfEditRequest): Promise<Started> {
  const off = preflight(deps, AREA);
  if (off) return off;
  const p = await prepare(deps, req, req.id);
  if (p.refusal) return p.refusal;
  const item = p.list.find((x) => String(x.port_forwarding_id) === req.id);
  if (!item) return refuse("conflict", "That rule is not in the Deco's list.", "not_found");
  const f = sendable(req);
  const body = pfEdit(item, f);
  const params = body.params as Obj;
  const keys = ["service_name", "protocol", "external_port", "internal_ip", "internal_port"];
  if (keys.every((k) => sameValue(item[k], params[k]))) {
    return refuse("invalid", "Nothing was changed.", "unchanged");
  }
  const at = (k: string) => keyPath(req.id, k);
  return start(
    deps,
    {
      area: AREA,
      write: "PORT_FORWARDING_MODIFY",
      read: LIST,
      body,
      paths: keys.map(at),
      expected: Object.fromEntries(keys.map((k) => [at(k), params[k]])),
      allowNewKeys: true,
      // The rule is still the one the form showed.
      expectedPaths: {
        read: LIST,
        values: Object.fromEntries(
          keys.filter((k) => item[k] !== undefined).map((k) => [at(k), item[k]]),
        ),
      },
      restore: (snap) => {
        const list = (snap as { port_forwarding_list?: Obj[] }).port_forwarding_list;
        return pfEditFromItem(list?.find((x) => String(x.port_forwarding_id) === req.id) ?? item);
      },
    },
    WATCHED,
  );
}

export async function removePortForward(deps: PfDeps, req: { id: string }): Promise<Started> {
  const off = preflight(deps, AREA);
  if (off) return off;
  deps.reads.invalidate(...WATCHED);
  const list = pfListReadSchema.parse((await deps.reads.get(LIST)).value);
  const item = list.port_forwarding_list.find((x) => idOf(x) === req.id) as Obj | undefined;
  if (!item) return refuse("conflict", "That rule is not in the Deco's list.", "not_found");
  const count = list.port_forwarding_list.length;
  return start(
    deps,
    {
      area: AREA,
      write: "PORT_FORWARDING_DELETE",
      read: LIST,
      body: pfDelete(req.id),
      paths: ["port_forwarding_list.#"],
      expected: { "port_forwarding_list.#": count - 1 },
      expectedPaths: { read: LIST, values: { "port_forwarding_list.#": count } },
      verify: (now) => {
        const l = pfListReadSchema.safeParse(now);
        if (!l.success) return "the rule list could not be read back";
        return l.data.port_forwarding_list.some((x) => idOf(x) === req.id)
          ? "the rule is still in the list"
          : null;
      },
      // Puts the rule back as a new one (the Deco gives it a new id).
      restore: (snap) => {
        const l = (snap as { port_forwarding_list?: Obj[] }).port_forwarding_list;
        return pfAddFromItem(l?.find((x) => String(x.port_forwarding_id) === req.id) ?? item);
      },
      restoreWrite: "PORT_FORWARDING_ADD",
    },
    WATCHED,
  );
}
