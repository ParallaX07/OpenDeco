// IPv6 service: the status and settings view, the settings write (one watched
// gate job, one or two requests) and the IPv6 firewall list. Reads go through the read layer;
// every write goes through the gate with the registry's typed confirmation.

import {
  ASSIGNED_TYPES,
  DIAL_TYPES,
  GET_ADDR_TYPES,
  firewallReadSchema,
  ipv6ReadSchema,
  type FirewallRule,
  type FirewallView,
  type Ipv6Read,
  type Ipv6Settings,
  type Ipv6View,
} from "../../../shared/schemas/ipv6.ts";
import { internetResultSchema } from "../../../shared/schemas/routerReads.ts";
import { createHash } from "node:crypto";
import type { z } from "zod";
import type { WriteBody } from "../../deco/port.ts";
import type { Gate, WriteSpec } from "../../gate/jobs.ts";
import type { WriteJobRow } from "../../repos/writeJobsRepo.ts";
import { GateRefusedError } from "../../gate/policy.ts";
import { leafPaths, sameValue } from "../../gate/verify.ts";
import { decodeText } from "../decode.ts";
import { readMeta, tryGet, type Reads } from "../reads.ts";
import { buildSetBody } from "./body.ts";

// A version token for a raw IPV6_GET value: a hash over the key-sorted JSON.
// The client echoes it back; the raw read (which can carry PPPoE credentials)
// is never served.
const canonical = (v: unknown): unknown =>
  Array.isArray(v)
    ? v.map(canonical)
    : v !== null && typeof v === "object"
      ? Object.fromEntries(
          Object.entries(v)
            .sort(([a], [b]) => (a < b ? -1 : 1))
            .map(([k, x]) => [k, canonical(x)]),
        )
      : v;
export const versionOf = (raw: unknown): string =>
  createHash("sha256")
    .update(JSON.stringify(canonical(raw)) ?? "")
    .digest("hex");

const oneOf = <T extends string>(list: readonly T[], v: unknown): v is T =>
  typeof v === "string" && (list as readonly string[]).includes(v);
const nonEmpty = (v: string | undefined) => (v ? v : null);

// The form's state while IPv6 is off: the one shape verified on the M4 (PPPoE
// + Sync IPv4 Account, Auto, PD on, auto DNS, SLAAC). IPv6 off has no other
// settings, so these only fill the form.
export const OFF_DEFAULTS: Ipv6Settings = {
  enabled: false,
  connectionType: "pppoev6",
  syncIpv4Account: true,
  getAddrType: "auto",
  prefixDelegation: true,
  autoDns: true,
  dns1: "",
  dns2: "",
  assignedType: "slaac",
};

type FromRead = { settings: Ipv6Settings; note: null } | { settings: null; note: string };

// The form values for a read, or why the form cannot show it. An on-read that
// lacks a key the type sends gives null: nothing is filled in.
export function settingsFromRead(read: Ipv6Read): FromRead {
  if (!read.enable_ipv6) return { settings: OFF_DEFAULTS, note: null };
  const no = (note: string): FromRead => ({ settings: null, note });
  const missing = (key: string) => no(`The Deco did not report ${key}, so it is not shown here.`);
  const wan = read.wan;
  if (!wan) return missing("wan");
  const dial = wan.dial_type;
  if (!oneOf(DIAL_TYPES, dial))
    return no(`This connection type (${String(dial)}) is not shown here.`);
  // Bridge sends only its type; 6to4 has no address type or prefix delegation.
  const defaults = OFF_DEFAULTS;
  if (dial === "bridge")
    return { settings: { ...defaults, enabled: true, connectionType: dial }, note: null };
  const full = dial === "dynamic_ipv6" || dial === "pppoev6";
  if (full && !oneOf(GET_ADDR_TYPES, wan.get_addr_type)) return missing("wan.get_addr_type");
  if (full && typeof wan.enable_prefix_delegation !== "boolean")
    return missing("wan.enable_prefix_delegation");
  if (typeof wan.enable_auto_dns !== "boolean") return missing("wan.enable_auto_dns");
  if (dial === "pppoev6" && typeof wan.enable_share_ipv4 !== "boolean") {
    return missing("wan.enable_share_ipv4");
  }
  if (!oneOf(ASSIGNED_TYPES, read.lan?.assigned_type)) return missing("lan.assigned_type");
  const manual = !wan.enable_auto_dns;
  if (manual && typeof wan.ip_info?.dns1 !== "string") return missing("wan.ip_info.dns1");
  return {
    settings: {
      enabled: true,
      connectionType: dial,
      syncIpv4Account: dial === "pppoev6" && wan.enable_share_ipv4 === true,
      getAddrType: full ? (wan.get_addr_type as Ipv6Settings["getAddrType"]) : defaults.getAddrType,
      prefixDelegation: full ? wan.enable_prefix_delegation === true : defaults.prefixDelegation,
      autoDns: wan.enable_auto_dns,
      dns1: manual ? (wan.ip_info?.dns1 ?? "") : "",
      dns2: manual ? (wan.ip_info?.dns2 ?? "") : "",
      assignedType: read.lan!.assigned_type as Ipv6Settings["assignedType"],
    },
    note: null,
  };
}

// `lastOn`: the newest saved IPV6_GET with IPv6 on (from SQLite, never a new
// router read), used to seed the form while IPv6 is off.
export async function loadIpv6(reads: Reads, lastOn?: () => unknown): Promise<Ipv6View> {
  const [r, net] = await Promise.all([reads.get("IPV6_GET"), tryGet(reads, "INTERNET_GET")]);
  const read = ipv6ReadSchema.parse(r.value);
  const status = net ? internetResultSchema.parse(net.value).ipv6 : undefined;
  const info = read.wan?.ip_info;
  const { settings, note } = settingsFromRead(read);
  let seed: Ipv6Settings | null = null;
  if (!read.enable_ipv6) {
    const saved = ipv6ReadSchema.safeParse(lastOn?.());
    seed = saved.success && saved.data.enable_ipv6 ? settingsFromRead(saved.data).settings : null;
  }
  return {
    ...readMeta([r, net]),
    enabled: read.enable_ipv6,
    status: {
      connectionType: read.enable_ipv6 ? (read.wan?.dial_type ?? null) : null,
      internet: status?.inet_status ?? null,
      address: nonEmpty(info?.ip) ?? nonEmpty(status?.ip_info?.ip),
      dns1: nonEmpty(info?.dns1),
      dns2: nonEmpty(info?.dns2),
    },
    lan: {
      prefix: read.lan?.prefix === undefined ? null : nonEmpty(String(read.lan.prefix)),
      address: nonEmpty(read.lan?.ip),
    },
    settings,
    settingsNote: note,
    seed,
    version: versionOf(r.value),
  };
}

export async function loadFirewall(reads: Reads): Promise<FirewallView> {
  const [list, v6] = await Promise.all([
    reads.get("IPV6_FIREWALL_LIST_GET"),
    reads.get("IPV6_GET"),
  ]);
  const read = firewallReadSchema.parse(list.value);
  return {
    ...readMeta([list, v6]),
    ipv6Enabled: ipv6ReadSchema.parse(v6.value).enable_ipv6,
    limit: read.firewall_list_limit ?? null,
    rules: read.firewall_list.flatMap((e) =>
      e.id === undefined
        ? []
        : [
            {
              id: String(e.id),
              ip: e.ip ?? "",
              port: Number(e.port),
              protocol: e.protocol ?? "",
              name: decodeText(e.name),
            },
          ],
    ),
    read,
  };
}

// Why a write was not started. The route maps `kind` to an HTTP status.
export type Refusal = { kind: "invalid" | "conflict"; error: string; reason?: string };
export type Started =
  | {
      ok: true;
      jobId: number;
      // One job per change (a two-request IPv6 change is still one job).
      jobIds: number[];
      warning: string | null;
      finished: Promise<WriteJobRow[]>;
    }
  | ({ ok: false } & Refusal);

export const refuse = (kind: Refusal["kind"], error: string, reason?: string): Started => ({
  ok: false,
  kind,
  error,
  reason,
});

// A gate refusal before anything was queued (area off, wrong word, writes stopped, busy).
export function fromGate(err: unknown): Started {
  if (!(err instanceof GateRefusedError)) throw err;
  return refuse(err.reason === "unconfirmed" ? "invalid" : "conflict", err.message, err.reason);
}

type Deps = { reads: Reads; gate: Pick<Gate, "submit" | "check"> };

const ipv6Spec = (body: WriteBody, confirm: string, over: Partial<WriteSpec> = {}): WriteSpec => ({
  area: "ipv6",
  write: "IPV6_SET",
  read: "IPV6_GET",
  body,
  // Only the keys sent: the read-back carries read-only keys too.
  paths: leafPaths(body.params),
  disruptive: true,
  confirm,
  ...over,
});

// The requests that put an IPV6_GET read back, in the M4's order: IPv6 off gives
// {enable_ipv6:false}; IPv6 on gives the two-request on order (buildSetBody). Throws
// when the read is a state the builder cannot express (then nothing is put back
// automatically).
export function restoreBodies(snapshot: unknown): WriteBody[] {
  const read = ipv6ReadSchema.safeParse(snapshot);
  if (!read.success) throw new Error("the IPv6 read cannot be parsed");
  const { settings, note } = settingsFromRead(read.data);
  if (!settings) throw new Error(note ?? "the IPv6 settings cannot be read");
  const built = buildSetBody(settings, read.data);
  if (!built.ok) throw new Error(built.why);
  return built.bodies;
}

// Saves the settings form as ONE gate job, even when the M4 needs two requests (the
// app's "older + lan" order): the gate sends them in order, verifies after the last and
// watches the line (Keep Changes / Revert). A failed check or no answer sends the saved
// settings back; a revert that would turn IPv6 on is left to the user. `version` is the
// token of the read the form was built from: the gate refuses if the Deco's read differs.
export async function saveSettings(
  { reads, gate }: Deps,
  req: { settings: Ipv6Settings; version: string; confirm: string },
): Promise<Started> {
  // The server's own raw read is the base, never anything the client sent.
  const current = (await reads.get("IPV6_GET")).value;
  if (versionOf(current) !== req.version) {
    return refuse(
      "conflict",
      "The IPv6 settings changed since you opened them. Reload and retry.",
      "stale",
    );
  }
  const basedOn = ipv6ReadSchema.parse(current);
  const built = buildSetBody(req.settings, basedOn);
  if (!built.ok) return refuse("invalid", built.why, "unsupported");
  // The undo is the current state. Turning IPv6 off never needs one to be safe (its revert
  // is never automatic); any other change is refused when the current state cannot be put back.
  let restore: (() => WriteBody[]) | undefined;
  try {
    restoreBodies(current);
    restore = () => restoreBodies(current);
  } catch (err) {
    if (built.kind !== "off") {
      return refuse(
        "conflict",
        `The current IPv6 settings cannot be put back automatically (${err instanceof Error ? err.message : "unknown"}), so the panel will not change them. Use the Deco app.`,
        "no_undo",
      );
    }
  }
  const body = built.bodies.at(-1)!;
  const spec = ipv6Spec(body, req.confirm, {
    leadRequests: built.bodies.slice(0, -1),
    // Only an off -> on change adds keys the saved snapshot lacks.
    allowNewKeys: !basedOn.enable_ipv6 && req.settings.enabled,
    expectedBefore: { read: "IPV6_GET", value: current },
    restore,
  });
  let started: ReturnType<Gate["submit"]>;
  try {
    started = gate.submit(spec);
  } catch (err) {
    return fromGate(err);
  }
  const finished = started.finished
    .then((j) => [j])
    .finally(() =>
      reads.invalidate("IPV6_GET", "INTERNET_GET", "IPV4_GET", "IPV6_FIREWALL_LIST_GET"),
    );
  return { ok: true, jobId: started.jobId, jobIds: [started.jobId], warning: null, finished };
}

const firewallSpec = (
  write: "IPV6_FIREWALL_LIST_ADD" | "IPV6_FIREWALL_LIST_REMOVE",
  body: WriteBody,
  confirm: string,
  basedOn: unknown,
  length: number,
  verify: (list: Ipv6FirewallList) => string | null,
): WriteSpec => ({
  area: "ipv6-firewall",
  write,
  read: "IPV6_FIREWALL_LIST_GET",
  body,
  // The ids are the router's, so the path check is only the count; `verify`
  // checks the entry itself. A failure stops writes (no restore body: a
  // re-added rule gets a new id).
  paths: ["firewall_list.length"],
  expected: { "firewall_list.length": length + (write === "IPV6_FIREWALL_LIST_ADD" ? 1 : -1) },
  disruptive: true,
  confirm,
  expectedBefore: { read: "IPV6_FIREWALL_LIST_GET", value: basedOn },
  // The gate's own fresh IPV6_GET must still say IPv6 is on.
  expectedPaths: { read: "IPV6_GET", values: { enable_ipv6: true } },
  verify: (current) => {
    const list = firewallReadSchema.safeParse(current);
    return list.success ? verify(list.data.firewall_list) : "the rule list could not be read back";
  },
});

type Ipv6FirewallList = z.infer<typeof firewallReadSchema>["firewall_list"];

async function firewallWrite(
  { reads, gate }: Deps,
  write: "IPV6_FIREWALL_LIST_ADD" | "IPV6_FIREWALL_LIST_REMOVE",
  body: WriteBody,
  req: { confirm: string; basedOn: unknown },
  length: number,
  verify: (list: Ipv6FirewallList) => string | null,
): Promise<Started> {
  // IPv6 on/off is checked fresh, not from the read cache; the gate checks it
  // again on its own snapshot.
  reads.invalidate("IPV6_GET");
  const v6 = ipv6ReadSchema.parse((await reads.get("IPV6_GET")).value);
  if (!v6.enable_ipv6) {
    return refuse(
      "conflict",
      "IPv6 is off. Turn it on first: a rule added now could not be removed.",
      "ipv6_off",
    );
  }
  const current = (await reads.get("IPV6_FIREWALL_LIST_GET")).value;
  if (!sameValue(current, req.basedOn)) {
    return refuse("conflict", "The rule list changed. Reload and retry.", "stale");
  }
  try {
    const s = gate.submit(firewallSpec(write, body, req.confirm, req.basedOn, length, verify));
    const finished = s.finished
      .then((job) => [job])
      .finally(() => reads.invalidate("IPV6_FIREWALL_LIST_GET"));
    return { ok: true, jobId: s.jobId, jobIds: [s.jobId], warning: null, finished };
  } catch (err) {
    return fromGate(err);
  }
}

// One rule as the router has it: the name goes out as base64 (docs/protocol/ipv6.md).
const ruleEntry = (rule: FirewallRule) => ({
  ip: rule.ip,
  port: rule.port,
  protocol: rule.protocol,
  name: Buffer.from(rule.name, "utf8").toString("base64"),
});
export const addRuleBody = (rule: FirewallRule): WriteBody => ({
  operation: "add",
  params: { firewall_list: [ruleEntry(rule)] },
});

export function addRule(
  deps: Deps,
  req: { rule: FirewallRule; basedOn: unknown; confirm: string },
): Promise<Started> {
  const based = firewallReadSchema.parse(req.basedOn);
  const list = based.firewall_list;
  if (based.firewall_list_limit !== undefined && list.length >= based.firewall_list_limit) {
    return Promise.resolve(refuse("conflict", "The rule list is full.", "full"));
  }
  const entry = ruleEntry(req.rule);
  return firewallWrite(
    deps,
    "IPV6_FIREWALL_LIST_ADD",
    addRuleBody(req.rule),
    req,
    list.length,
    (now) =>
      now.some(
        (e) =>
          e.ip === entry.ip &&
          Number(e.port) === entry.port &&
          e.protocol === entry.protocol &&
          e.name === entry.name,
      )
        ? null
        : "the new rule is not in the list",
  );
}

export function removeRule(
  deps: Deps,
  req: { id: string; basedOn: unknown; confirm: string },
): Promise<Started> {
  const list = firewallReadSchema.parse(req.basedOn).firewall_list;
  if (!list.some((e) => e.id !== undefined && String(e.id) === req.id)) {
    return Promise.resolve(refuse("conflict", "That rule is not in the list.", "stale"));
  }
  return firewallWrite(
    deps,
    "IPV6_FIREWALL_LIST_REMOVE",
    { operation: "remove", params: { firewall_list: [{ id: req.id }] } },
    req,
    list.length,
    (now) =>
      now.some((e) => e.id !== undefined && String(e.id) === req.id)
        ? "the removed rule is still in the list"
        : null,
  );
}
