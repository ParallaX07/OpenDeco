// IPv6 service: the status and settings view, the settings write (one watched
// gate job, one or two requests) and the IPv6 firewall list. Reads go through the read layer;
// every write goes through the gate with the registry's typed confirmation.

import {
  ASSIGNED_TYPES,
  DIAL_TYPES,
  GET_ADDR_TYPES,
  firewallReadSchema,
  ipv6ClientsReadSchema,
  ipv6ReadSchema,
  type FirewallRule,
  type FirewallView,
  type Ipv6ClientsView,
  type Ipv6Read,
  type Ipv6Settings,
  type Ipv6View,
  untestedChange,
} from "../../../shared/schemas/ipv6.ts";
import { canonicalV6, strip64 } from "../../../shared/ipv6Addr.ts";
import { internetResultSchema } from "../../../shared/schemas/routerReads.ts";
import { createHash } from "node:crypto";
import type { z } from "zod";
import type { WriteBody } from "../../deco/port.ts";
import { getEntry } from "../../deco/registry.ts";
import type { Gate, WriteSpec } from "../../gate/jobs.ts";
import type { WriteJobRow } from "../../repos/writeJobsRepo.ts";
import { weakIpv6Shapes } from "../../gate/ipv6Body.ts";
import { stripSnapshotSecrets } from "../../gate/snapshotSecrets.ts";
import { GateRefusedError } from "../../gate/policy.ts";
import { registerSecretValue } from "../../log.ts";
import { leafPaths, sameValue } from "../../gate/verify.ts";
import { mapClientType } from "../clients/clients.ts";
import { decodeText } from "../decode.ts";
import { readMeta, tryGet, type Reads } from "../reads.ts";
import { checkFirewallRule, lanAddressRefusal, localHostV6 } from "./firewallGuard.ts";
import { buildSetBody, runsOwnAccount } from "./body.ts";

// A version token for a raw IPV6_GET value: a hash over the key-sorted JSON, with any
// PPPoE password taken out first (the token is served; a hash of a short password could
// be guessed). The client echoes it back; the raw read is never served.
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
    .update(JSON.stringify(canonical(stripSnapshotSecrets(raw))) ?? "")
    .digest("hex");

const oneOf = <T extends string>(list: readonly T[], v: unknown): v is T =>
  typeof v === "string" && (list as readonly string[]).includes(v);
const nonEmpty = (v: string | undefined) => (v ? v : null);

// The form's state while IPv6 is off: the one shape verified on the M4 (PPPoE
// + Sync IPv4 Account, Auto, PD on, auto DNS, SLAAC). IPv6 off has no other
// settings, so these only fill the form.
// The form values a read gives. The password is never read: always "" here, and the view
// drops the key (forView).
type ViewSettings = Ipv6Settings;
const forView = (s: Ipv6Settings | null): Omit<Ipv6Settings, "password"> | null => {
  if (!s) return null;
  const { password: _never, ...rest } = s;
  return rest;
};

export const OFF_DEFAULTS: ViewSettings = {
  enabled: false,
  connectionType: "pppoev6",
  syncIpv4Account: true,
  username: "",
  password: "",
  getAddrType: "auto",
  prefixDelegation: true,
  autoDns: true,
  dns1: "",
  dns2: "",
  assignedType: "slaac",
};

type FromRead = { settings: ViewSettings; note: null } | { settings: null; note: string };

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
      // The app shows the username it reads (it decodes the base64); never the password.
      username:
        dial === "pppoev6" && wan.enable_share_ipv4 === false
          ? decodeText(wan.user_info?.username)
          : "",
      password: "",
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
// The app reads a PPPoE IPv6 password from IPV6_GET (InternetIPv6SettingFragment i3
// :1173-1175, cachePassword), so a read may carry it in clear text or base64: masked in
// every log line from the first read on, as read and decoded. It is never put in a view,
// and snapshots drop it (stripSnapshotSecrets).
export function registerReadSecrets(raw: unknown): void {
  const wan = (raw as { wan?: { user_info?: { password?: unknown } } } | null)?.wan;
  const pw = wan?.user_info?.password;
  if (typeof pw !== "string" || pw === "") return;
  registerSecretValue(pw);
  const plain = decodeText(pw);
  if (plain !== pw) registerSecretValue(plain);
}

export async function loadIpv6(reads: Reads, lastOn?: () => unknown): Promise<Ipv6View> {
  const [r, net] = await Promise.all([reads.get("IPV6_GET"), tryGet(reads, "INTERNET_GET")]);
  registerReadSecrets(r.value);
  const read = ipv6ReadSchema.parse(r.value);
  const status = net ? internetResultSchema.parse(net.value).ipv6 : undefined;
  const info = read.wan?.ip_info;
  const { settings, note } = settingsFromRead(read);
  let seed: ViewSettings | null = null;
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
    settings: forView(settings),
    settingsNote: note,
    seed: forView(seed),
    version: versionOf(r.value),
  };
}

export async function loadFirewall(reads: Reads): Promise<FirewallView> {
  const [list, v6] = await Promise.all([
    reads.get("IPV6_FIREWALL_LIST_GET"),
    reads.get("IPV6_GET"),
  ]);
  registerReadSecrets(v6.value);
  const read = firewallReadSchema.parse(list.value);
  return {
    ...readMeta([list, v6]),
    ipv6Enabled: ipv6ReadSchema.parse(v6.value).enable_ipv6,
    limit: read.firewall_list_limit ?? null,
    canEdit: getEntry("IPV6_FIREWALL_LIST_MODIFY")?.grade === "m4-verified",
    rules: read.firewall_list.flatMap((e) =>
      e.id === undefined
        ? []
        : [
            {
              id: String(e.id),
              ip: e.ip ?? "",
              port: /^\d+$/.test(String(e.port)) ? Number(e.port) : String(e.port ?? "?"),
              protocol: e.protocol ?? "",
              name: decodeText(e.name),
            },
          ],
    ),
    read,
  };
}

// The devices a firewall rule can be added for, in the router's order: one row per address
// (a device may have several). Addresses the add would refuse are left out.
export async function loadIpv6Clients(reads: Reads): Promise<Ipv6ClientsView> {
  const v6 = await reads.get("IPV6_GET");
  registerReadSecrets(v6.value);
  const read = ipv6ReadSchema.parse(v6.value);
  // Never read the list with IPv6 off: that read makes the Deco ping its neighbours.
  if (!read.enable_ipv6) return { ...readMeta([v6]), clients: [] };
  const list = await reads.get("IPV6_CLIENT_LIST_GET");
  const clients = new Map<string, Ipv6ClientsView["clients"][number]>();
  for (const e of ipv6ClientsReadSchema.parse(list.value).client_list) {
    const ip = canonicalV6(strip64(e.ip ?? ""));
    if (ip === null || clients.has(ip) || lanAddressRefusal(read, ip)) {
      continue;
    }
    const name = decodeText(e.name).trim() || "Unknown device";
    clients.set(ip, { name, ip, type: mapClientType(e.client_type) });
  }
  return { ...readMeta([list, v6]), clients: [...clients.values()] };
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
export type FirewallDeps = Deps & {
  // This computer: the panel's own port is never opened on it.
  panelPort: number;
  hostV6?: () => string[];
  // scripts/live/ipv6-firewall.ts only: its throwaway rule is for a documentation address, which
  // is on no network, so the address checks are skipped.
  anyAddress?: boolean;
};

const ipv6Spec = (body: WriteBody, confirm: string, over: Partial<WriteSpec> = {}): WriteSpec => ({
  area: "ipv6",
  write: "IPV6_SET",
  read: "IPV6_GET",
  body,
  // Only the keys sent: the read-back carries read-only keys too. The PPPoE account is not
  // compared (the read never has the password and may re-encode the username): the
  // connectivity check after the change is what proves it.
  paths: leafPaths(body.params).filter((p) => !p.startsWith("wan.user_info.")),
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
  req: { settings: Ipv6Settings; version: string; confirm: string; acceptUnverified?: boolean },
): Promise<Started> {
  // A typed password is masked in every log line from here on.
  registerSecretValue(req.settings.password);
  // The server's own raw read is the base, never anything the client sent.
  const current = (await reads.get("IPV6_GET")).value;
  registerReadSecrets(current);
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
  // The PPPoE IPv6 password is never read, so an own-account state can only be put back
  // by a change that keeps that same account as it is (the undo then sends no user_info).
  const keepsAccount =
    req.settings.connectionType === "pppoev6" &&
    !req.settings.syncIpv4Account &&
    built.bodies.every((b) => !JSON.stringify(b.params).includes('"user_info"'));
  if (built.kind === "on" && runsOwnAccount(current) && !keepsAccount) {
    return refuse(
      "conflict",
      "IPv6 runs PPPoE with its own account, and the Deco never shows its password, so the panel could not put it back if this change fails. Turn IPv6 off first (then set it up again here), or use the Deco app.",
      "no_undo",
    );
  }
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
  // Settings below m4-verified go out only when the user accepted them
  // (2026-12-20), in the change or in its undo; the gate and the port check the shapes again.
  const weak = (bodies: WriteBody[]) => bodies.some((b) => weakIpv6Shapes(b.params).length > 0);
  const untested = weak(built.bodies) || (built.kind === "on" && !!restore && weak(restore()));
  if (untested && req.acceptUnverified !== true) {
    const from = basedOn.enable_ipv6 ? settingsFromRead(basedOn).settings : null;
    const names = untestedChange(req.settings, from);
    return refuse(
      "invalid",
      `Untested on your Deco: ${names.length > 0 ? names.join("; ") : "this combination"}. Tick "Send untested settings" to send them.`,
      "unverified",
    );
  }
  const body = built.bodies.at(-1)!;
  const spec = ipv6Spec(body, req.confirm, {
    leadRequests: built.bodies.slice(0, -1),
    // Only an off -> on change adds keys the saved snapshot lacks.
    allowNewKeys: !basedOn.enable_ipv6 && req.settings.enabled,
    expectedBefore: { read: "IPV6_GET", value: current },
    restore,
    ...(untested && { acceptUnverified: true }),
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

type FirewallWrite =
  | "IPV6_FIREWALL_LIST_ADD"
  | "IPV6_FIREWALL_LIST_MODIFY"
  | "IPV6_FIREWALL_LIST_REMOVE";
const LENGTH_CHANGE: Record<FirewallWrite, number> = {
  IPV6_FIREWALL_LIST_ADD: 1,
  IPV6_FIREWALL_LIST_MODIFY: 0,
  IPV6_FIREWALL_LIST_REMOVE: -1,
};

const firewallSpec = (
  write: FirewallWrite,
  body: WriteBody,
  confirm: string,
  basedOn: unknown,
  length: number,
  prefix: string,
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
  expected: { "firewall_list.length": length + LENGTH_CHANGE[write] },
  disruptive: true,
  confirm,
  expectedBefore: { read: "IPV6_FIREWALL_LIST_GET", value: basedOn },
  // The gate's own fresh IPV6_GET must still say IPv6 is on, with the prefix checked here.
  expectedPaths: { read: "IPV6_GET", values: { enable_ipv6: true, "lan.prefix": prefix } },
  verify: (current) => {
    const list = firewallReadSchema.safeParse(current);
    return list.success ? verify(list.data.firewall_list) : "the rule list could not be read back";
  },
});

type Ipv6FirewallList = z.infer<typeof firewallReadSchema>["firewall_list"];

// A list's rules by content, in no order and without the ids (the Deco may renumber them): the
// rules a write did not touch must read the same after it.
const contentOf = (list: Ipv6FirewallList) =>
  list.map(({ id: _id, ...rest }) => JSON.stringify(canonical(rest))).sort();

async function firewallWrite(
  { reads, gate }: Pick<Deps, "reads" | "gate">,
  write: FirewallWrite,
  body: WriteBody,
  req: { confirm: string; basedOn: unknown },
  length: number,
  verify: (list: Ipv6FirewallList) => string | null,
  guard?: (v6: Ipv6Read, list: Ipv6FirewallList) => { reason: string; message: string } | null,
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
  // Upstream saw the remove fail on a missing prefix: a rule added then might be stuck.
  const prefix = v6.lan?.prefix;
  if (typeof prefix !== "string" || prefix.trim() === "") {
    return refuse(
      "conflict",
      "IPv6 is on but has no address prefix from your provider, so rules cannot be changed safely.",
      "no_prefix",
    );
  }
  const current = (await reads.get("IPV6_FIREWALL_LIST_GET")).value;
  if (!sameValue(current, req.basedOn)) {
    return refuse("conflict", "The rule list changed. Reload and retry.", "stale");
  }
  const bad = guard?.(v6, firewallReadSchema.parse(current).firewall_list);
  if (bad) return refuse("invalid", bad.message, bad.reason);
  try {
    const s = gate.submit(
      firewallSpec(write, body, req.confirm, req.basedOn, length, prefix, verify),
    );
    const finished = s.finished
      .then((job) => [job])
      .finally(() => reads.invalidate("IPV6_FIREWALL_LIST_GET"));
    return { ok: true, jobId: s.jobId, jobIds: [s.jobId], warning: null, finished };
  } catch (err) {
    return fromGate(err);
  }
}

// One rule as the router has it: the name goes out as base64 (docs/protocol/ipv6.md), the address
// in its canonical spelling.
const ruleEntry = (rule: FirewallRule) => ({
  ip: canonicalV6(rule.ip) ?? rule.ip,
  port: rule.port,
  protocol: rule.protocol,
  name: Buffer.from(rule.name, "utf8").toString("base64"),
});
export const addRuleBody = (rule: FirewallRule): WriteBody => ({
  operation: "add",
  params: { firewall_list: [ruleEntry(rule)] },
});

export function addRule(
  deps: FirewallDeps,
  req: { rule: FirewallRule; basedOn: unknown; confirm: string },
): Promise<Started> {
  const based = firewallReadSchema.parse(req.basedOn);
  const list = based.firewall_list;
  if (based.firewall_list_limit !== undefined && list.length >= based.firewall_list_limit) {
    return Promise.resolve(refuse("conflict", "The rule list is full.", "full"));
  }
  return firewallWrite(
    deps,
    "IPV6_FIREWALL_LIST_ADD",
    addRuleBody(req.rule),
    req,
    list.length,
    holdsRule(req.rule, list),
    ruleGuard(deps, req.rule),
  );
}

// Why a read-back is not `others` plus this one rule, or null when it is.
const holdsRule = (rule: FirewallRule, others: Ipv6FirewallList) => (now: Ipv6FirewallList) => {
  const entry = ruleEntry(rule);
  const at = now.findIndex(
    (e) =>
      canonicalV6(e.ip ?? "") === entry.ip &&
      Number(e.port) === entry.port &&
      e.protocol === entry.protocol &&
      e.name === entry.name,
  );
  if (at === -1) return "the rule as sent is not in the list";
  return sameValue(contentOf(now.toSpliced(at, 1)), contentOf(others))
    ? null
    : "another rule changed";
};

// `editing`: the id of the rule being replaced, which is no duplicate of itself.
const ruleGuard = (deps: FirewallDeps, rule: FirewallRule, editing?: string) =>
  deps.anyAddress
    ? undefined
    : (v6: Ipv6Read, existing: Ipv6FirewallList) =>
        checkFirewallRule({
          rule,
          v6,
          existing: existing.filter((e) => editing === undefined || String(e.id) !== editing),
          hostV6: (deps.hostV6 ?? localHostV6)(),
          panelPort: deps.panelPort,
        });

// The app's edit (FirewallDetailActivity): the whole rule, with the id it was read with. The app's
// code shows no operation word; "edit" is what the test M4 took for its other list edits (0x40B2,
// 0x40C2, 0x4297).
export const editRuleBody = (id: string, rule: FirewallRule): WriteBody => ({
  operation: "edit",
  params: { firewall_list: [{ id, ...ruleEntry(rule) }] },
});

export function editRule(
  deps: FirewallDeps,
  req: { id: string; rule: FirewallRule; basedOn: unknown; confirm: string },
): Promise<Started> {
  const list = firewallReadSchema.parse(req.basedOn).firewall_list;
  const others = list.filter((e) => e.id === undefined || String(e.id) !== req.id);
  if (others.length !== list.length - 1) {
    return Promise.resolve(refuse("conflict", "That rule is not in the list.", "stale"));
  }
  return firewallWrite(
    deps,
    "IPV6_FIREWALL_LIST_MODIFY",
    editRuleBody(req.id, req.rule),
    req,
    list.length,
    holdsRule(req.rule, others),
    ruleGuard(deps, req.rule, req.id),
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
      // By content, not by id: the Deco may give a freed id to another rule.
      sameValue(contentOf(now), contentOf(list.filter((e) => String(e.id) !== req.id)))
        ? null
        : "the list is not the old one without the removed rule",
  );
}
