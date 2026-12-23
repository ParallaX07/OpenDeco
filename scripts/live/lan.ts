// live:lan -- the reversible NAT Forwarding and Static Routing writes on throwaway values, ONE
// step per run, built by the same feature services the panel's routes call
// (features/lan/switches.ts, portForwarding.ts, staticRoutes.ts), so a run proves the UI's
// bodies and their guards. This script builds no body of its own. Body sources:
// docs/protocol/lan.md (test plan, steps 1-4).
//
//   vp run live:lan -- --step <step> [--ip <free LAN ip>] [--gateway <LAN ip>] --yes
//   vp run live:lan -- --step <step> --dry-run     logs in once, only reads, prints the body
//
//     --step upnp-writeback  UPNP_SET {enable:<current>}                  (nothing should change)
//     --step upnp-flip       UPNP_SET {enable:<not current>}
//     --step upnp-restore    the value before the last upnp-flip (data/lan-verify/)
//     --step sip-writeback | sip-flip | sip-restore                       (same, SIP ALG)
//     --step pf-add --ip <ip>   a rule "deco-panel-test", TCP, external 40999 -> <ip>:40999;
//                               the ip must be in the LAN, not reserved, not a client or a lease,
//                               not a Deco, not this computer. Records the new rule's id.
//     --step pf-edit            only the name -> "deco-panel-test2", on the recorded id
//     --step pf-remove          the recorded id
//     --step pf-restore-check   read only: the list, to see it is empty of our rule again
//     --step route-add --gateway <ip>   203.0.113.0/255.255.255.0 (documentation net) via a LAN
//                               device that is not a Deco, this computer or the LAN IP; name
//                               "deco-panel-test". Records the id and how the name reads back
//                               (plain or base64: docs/protocol/lan.md's open question).
//     --step route-edit         only the name -> "deco-panel-test2", on the recorded id
//     --step route-remove       the recorded id
//   Run them in this order, one run each, each with explicit approval. There is no DDNS step
//   (DDNS is off on the M4, so turning it off is moot).
//
//   needs DECO_MODE=live, DECO_HOST, DECO_EMAIL, DECO_PASSWORD; close the Deco app first; no
//   panel server running. A real run needs --yes (without it, nothing happens: run --dry-run
//   first to see the exact body). pf-restore-check only reads, so it needs neither.
//
// Safety: every write goes through the write gate (snapshot of the list read, send, wait out the
// lock, read back, verify, audit); the services' guards run first. The throwaway rule and route
// are only ever edited or removed by the id a done add step recorded, and only while the item
// still looks like ours. A flip compares the value with the last one in docs/capabilities.md
// ("UPNP state" / "SIP ALG state" rows) and refuses when it differs: the user may have changed
// it, so ask why first. A restore refuses when the value is no longer the one the flip set.
// One login attempt, never retried; the session is released at the end.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { ipv4ToInt } from "../../src/shared/ipv4.ts";
import { inNetwork } from "../../src/shared/lanRules.ts";
import { dhcpReadSchema } from "../../src/shared/schemas/dhcp.ts";
import { pfFieldsSchema, type PfFields } from "../../src/shared/schemas/portForwarding.ts";
import { ROUTE_CONFIRM, routeFieldsSchema } from "../../src/shared/schemas/staticRoutes.ts";
import {
  clientLeaseResultSchema,
  clientListResultSchema,
  reservationListResultSchema,
} from "../../src/shared/schemas/routerReads.ts";
import { closeDb, dbFileFor, openDb, type Db } from "../../src/server/db/client.ts";
import { createLivePort } from "../../src/server/deco/port.ts";
import { EXPECTED_FIRMWARE, getEntry } from "../../src/server/deco/registry.ts";
import {
  DecoSession,
  sessionConfigFromEnv,
  type SessionDeps,
} from "../../src/server/deco/session.ts";
import { loadDotEnv, parseEnv, type Env } from "../../src/server/env.ts";
import { localHostIdentity, type HostSource } from "../../src/server/features/clients/guard.ts";
import { isIpv4 } from "../../src/server/features/connectivity/connectivity.ts";
import type { Started } from "../../src/server/features/ipv6/ipv6.ts";
import { loadLanFacts } from "../../src/server/features/lan/common.ts";
import {
  addPortForward,
  editPortForward,
  loadPortForwarding,
  removePortForward,
  type PfDeps,
} from "../../src/server/features/lan/portForwarding.ts";
import {
  addStaticRoute,
  editStaticRoute,
  loadStaticRoutes,
  removeStaticRoute,
} from "../../src/server/features/lan/staticRoutes.ts";
import { loadSwitch, saveSwitch, type SwitchKind } from "../../src/server/features/lan/switches.ts";
import { createReads, ReadsUnavailableError, tryGet } from "../../src/server/features/reads.ts";
import { createGate, type Gate } from "../../src/server/gate/jobs.ts";
import { createLockout } from "../../src/server/gate/lockout.ts";
import { GateRefusedError, policyRepo } from "../../src/server/gate/policy.ts";
import { redact, registerSecrets } from "../../src/server/log.ts";
import { loginLockRepo } from "../../src/server/repos/loginLockRepo.ts";
import { LOCK_MESSAGE } from "./snapshot.ts";
import { liveDbRefusal, panelServerProbe } from "./lib/preflight.ts";
import { isRec, jobDone, openRecord, readRecords, writeRecord, type Rec } from "./lib/records.ts";
import { onInterrupt, settleRun, stopAfterSend } from "./lib/stop.ts";

export const STEPS = [
  "upnp-writeback",
  "upnp-flip",
  "upnp-restore",
  "sip-writeback",
  "sip-flip",
  "sip-restore",
  "pf-add",
  "pf-edit",
  "pf-remove",
  "pf-restore-check",
  "route-add",
  "route-edit",
  "route-remove",
] as const;
export type Step = (typeof STEPS)[number];

// The throwaway values (docs/protocol/lan.md safe test plan). 203.0.113.0/24 is the
// documentation network (RFC 5737): nothing is ever routed there.
export const PF_NAME = "deco-panel-test";
export const PF_NAME_EDITED = "deco-panel-test2";
export const PF_PORT = "40999";
export const ROUTE_NAME = PF_NAME;
export const ROUTE_NAME_EDITED = PF_NAME_EDITED;
export const ROUTE_NET = { ip: "203.0.113.0", mask: "255.255.255.0" } as const;

export const RUNBOOK =
  "A write did not finish cleanly, so the panel stops writes. Check the Deco app -> More -> " +
  "Advanced -> NAT Forwarding (Port Forwarding, UPNP, SIP ALG) and Static Routing, undo what is " +
  `left (the rule or route named "${PF_NAME}" or "${PF_NAME_EDITED}"), then clear the stop in the panel. ` +
  "Don't retry the write.";

const b64 = (s: string) => Buffer.from(s, "utf8").toString("base64");
const onOff = (v: boolean) => (v ? "on" : "off");

const SWITCH = {
  upnp: { kind: "upnp", label: "UPNP", row: "UPNP state" },
  sip: { kind: "sip-alg", label: "SIP ALG", row: "SIP ALG state" },
} as const;

// The last value docs/capabilities.md records for a switch: a Device facts row whose first cell is
// `<row>` (optionally followed by a note) and whose second cell starts with on or off.
export function recordedSwitch(capabilities: string, row: string): boolean | undefined {
  const esc = row.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const m = new RegExp(`^\\|\\s*${esc}\\b[^|]*\\|\\s*(on|off)\\b`, "im").exec(capabilities);
  return m ? m[1]!.toLowerCase() === "on" : undefined;
}

export type LanDeps = {
  env: Env;
  // Tests: whether a panel server is running (default: its port on this host answers).
  panelRunning?: () => Promise<boolean>;
  // The LIVE database (dbFileFor("live")); tests pass a temp one.
  db: Db;
  step?: string;
  ip?: string;
  gateway?: string;
  yes?: boolean;
  dryRun?: boolean;
  makeSession?: () => DecoSession;
  // The panel host's own addresses (the guards refuse them as a target or a gateway).
  host?: HostSource;
  outDir?: string;
  capabilitiesFile?: string;
  now?: () => number;
  print?: (line: string) => void;
};

export type LanResult = { exitCode: number; file: string | null; bodies: unknown[] };

const DRY_RUN = Symbol("dry-run");

export async function runLan(deps: LanDeps): Promise<LanResult> {
  const print = (line: string) => (deps.print ?? console.log)(redact(line));
  const now = deps.now ?? Date.now;
  const outDir = deps.outDir ?? join("data", "lan-verify");
  const refuse = (why: string): LanResult => {
    print(`Refusing to run: ${why}`);
    return { exitCode: 2, file: null, bodies: [] };
  };

  const step = deps.step as Step | undefined;
  if (!step || !STEPS.includes(step)) return refuse(`pass --step ${STEPS.join("|")}.`);
  if (step === "pf-add") {
    if (!deps.ip || !isIpv4(deps.ip)) return refuse("--step pf-add needs --ip <unused LAN IPv4>.");
  } else if (deps.ip !== undefined) {
    return refuse("--ip belongs to --step pf-add only.");
  }
  if (step === "route-add") {
    if (!deps.gateway || !isIpv4(deps.gateway)) {
      return refuse("--step route-add needs --gateway <LAN IPv4 of another device>.");
    }
  } else if (deps.gateway !== undefined) {
    return refuse("--gateway belongs to --step route-add only.");
  }
  if (deps.env.DECO_MODE !== "live") return refuse("set DECO_MODE=live.");
  const readOnly = step === "pf-restore-check";
  if (!readOnly && !deps.dryRun && !deps.yes) {
    return refuse(
      "pass --yes to send this step (run it with --dry-run first: it logs in once and prints the exact body without sending).",
    );
  }
  const stopped = policyRepo.stopped(deps.db);
  if (stopped) return refuse(`writes are stopped (job ${stopped.jobId}: ${stopped.reason}).`);
  if (loginLockRepo.get(deps.db).locked) return refuse("logins are locked; see the runbook.");

  // What earlier runs left: the ids and values the later steps work on.
  const recs = readRecords(outDir);
  const pfOpen = openRecord(recs, "pf-add", "pf-remove", (r) => typeof r.ruleId === "string");
  const routeOpen = openRecord(
    recs,
    "route-add",
    "route-remove",
    (r) => typeof r.routeId === "string",
  );
  const sw = step.startsWith("upnp") ? SWITCH.upnp : SWITCH.sip;
  let restore: Rec | undefined;
  if (step === "upnp-restore" || step === "sip-restore") {
    restore = recs.findLast(
      (r) => r.step === `${step.slice(0, -"restore".length)}flip` && jobDone(r),
    );
    if (!restore || typeof restore.before !== "boolean" || typeof restore.set !== "boolean") {
      return refuse(
        `no finished ${step.replace("restore", "flip")} record in ${outDir}; run it first.`,
      );
    }
    // A restore that already ran after that flip has nothing left to undo.
    const later = recs.filter(
      (r) => r.step === step && jobDone(r) && Number(r.startedAt) > Number(restore!.startedAt),
    );
    if (later.length > 0) return refuse(`${step} already ran after the last flip.`);
  }
  if (step === "pf-add" && pfOpen) {
    return refuse("an earlier pf-add is not removed yet: run --step pf-remove first.");
  }
  if ((step === "pf-edit" || step === "pf-remove") && !pfOpen) {
    return refuse(`no finished pf-add record in ${outDir} that is still open; run pf-add first.`);
  }
  if (step === "route-add" && routeOpen) {
    return refuse("an earlier route-add is not removed yet: run --step route-remove first.");
  }
  if ((step === "route-edit" || step === "route-remove") && !routeOpen) {
    return refuse(
      `no finished route-add record in ${outDir} that is still open; run route-add first.`,
    );
  }
  // Another run's jobs are never resumed here, and one writer at a time.
  const busy = await liveDbRefusal(deps.db, deps.panelRunning ?? panelServerProbe(deps.env));
  if (busy) return refuse(busy);

  const session =
    deps.makeSession?.() ??
    new DecoSession({ db: deps.db, config: sessionConfigFromEnv(deps.env) } satisfies SessionDeps);
  const inner = createLivePort(session);
  const realGate: Gate = createGate({
    db: deps.db,
    mode: "live",
    port: inner,
    session,
    lockout: createLockout(),
    enabledAreas: ["nat", "routes"],
    allowUnverified: true,
    holdFullWhenNeverClosed: true,
  });

  const sentBodies: unknown[] = [];
  const will: unknown[] = [];
  let sentWrite: string | null = null;
  // Shows the exact body, then (unless this is a dry run) submits it.
  const gate: Pick<Gate, "submit" | "preflight"> = {
    preflight: (area) => realGate.preflight(area),
    submit(spec) {
      const opcode = getEntry(spec.write)?.opcode;
      print(`will send ${spec.write}${opcode ? ` (0x${opcode.toString(16)})` : ""}:`);
      print(JSON.stringify(spec.body));
      will.push(spec.body);
      if (deps.dryRun) throw DRY_RUN;
      sentBodies.push(spec.body);
      sentWrite = spec.write;
      return realGate.submit(spec);
    },
  };
  const reads = createReads({ port: inner, session: { status: () => session.status() }, now });
  const svc: PfDeps = {
    reads,
    gate,
    panelPort: deps.env.PORT,
    ...(deps.host && { host: deps.host }),
  };
  const hostIps = () => (deps.host ?? localHostIdentity)().ips;

  const startedAt = now();
  let exitCode = 0;
  let firmware: string | null = null;
  let job: { id: number; state: string; error: string | null } | null = null;
  const summary: Rec = {};
  const haltIfSent = stopAfterSend(deps.db, now, () => realGate.createdIds());
  // Ctrl-C or kill: revert any pending change, persist the stop, let go of the session.
  const offInterrupt = onInterrupt({
    db: deps.db,
    gate: realGate,
    halt: haltIfSent,
    close: () => session.close(),
    print,
  });
  const stop = (why: string) => {
    exitCode = 1;
    print(`STOPPED: ${why}`);
    // A run that queued a write really stops the gate; a printed line is not a stop.
    const halted = haltIfSent(why);
    if (halted) print(halted);
  };
  // A step that refused before sending anything: no job, so no stop is set.
  const nothingSent = (why: string) => stop(`${why}; nothing sent`);

  // The throwaway rule's list entry, by recorded id, only while it still looks like ours.
  const ourRule = async (id: string, ip: string, names: readonly string[]) => {
    reads.invalidate("PORT_FORWARDING_LIST_GET");
    const view = await loadPortForwarding(reads);
    const rule = view.rules.find((r) => r.id === id);
    const ok =
      rule &&
      names.includes(rule.name) &&
      rule.externalPort === PF_PORT &&
      rule.internalPort === PF_PORT &&
      rule.internalIp === ip;
    return { view, rule: ok ? rule : undefined };
  };
  const ourRoute = async (id: string, gateway: string, names: readonly string[]) => {
    reads.invalidate("ROUTE_STATIC_LIST_GET");
    const view = await loadStaticRoutes(reads);
    const route = view.routes.find((r) => r.id === id);
    const ok =
      route &&
      names.includes(route.name) &&
      route.ip === ROUTE_NET.ip &&
      route.mask === ROUTE_NET.mask &&
      route.gateway === gateway;
    return { view, route: ok ? route : undefined };
  };
  const rawList = async (name: string, key: string): Promise<Rec[]> => {
    reads.invalidate(name);
    const v = (await reads.get(name)).value;
    const list = isRec(v) ? v[key] : undefined;
    return Array.isArray(list) ? list.filter(isRec) : [];
  };

  try {
    let started: Started | null = null;
    // After the write: what to read and compare. Set per step.
    let afterCheck: (() => Promise<string | null>) | null = null;
    try {
      // The first read logs in (the one login attempt of this run).
      await reads.get("LAN_IP_GET");
      firmware = session.status().firmware;
      if (firmware !== EXPECTED_FIRMWARE) {
        nothingSent(
          `the Deco's firmware is ${firmware ?? "unknown"}, not the verified ${EXPECTED_FIRMWARE}`,
        );
        return { exitCode, file: null, bodies: [] };
      }

      if (step.startsWith("upnp") || step.startsWith("sip")) {
        const view = await loadSwitch(reads, sw.kind as SwitchKind);
        const current = view.enabled;
        summary.kind = sw.kind;
        summary.before = current;
        print(`${sw.label} is ${onOff(current)} now.`);
        let target = current;
        if (step.endsWith("flip")) {
          const caps = readFileSync(
            deps.capabilitiesFile ?? join(import.meta.dirname, "../../docs/capabilities.md"),
            "utf8",
          );
          const recorded = recordedSwitch(caps, sw.row);
          if (recorded === undefined) {
            nothingSent(
              `docs/capabilities.md has no "${sw.row}" row to compare ${sw.label} with; add one with the value the user last chose`,
            );
            return { exitCode, file: null, bodies: [] };
          }
          print(`docs/capabilities.md last recorded ${sw.label} as ${onOff(recorded)}.`);
          if (recorded !== current) {
            nothingSent(
              `${sw.label} is ${onOff(current)} but docs/capabilities.md recorded ${onOff(recorded)}: the user may have changed it; ask why before flipping`,
            );
            return { exitCode, file: null, bodies: [] };
          }
          target = !current;
        } else if (step.endsWith("restore")) {
          if (current !== restore!.set) {
            nothingSent(
              `${sw.label} is ${onOff(current)} but the flip set ${onOff(restore!.set as boolean)}: it changed since; ask the user why before putting it back`,
            );
            return { exitCode, file: null, bodies: [] };
          }
          target = restore!.before as boolean;
        }
        summary.set = target;
        started = await saveSwitch(svc, sw.kind, target, { writeBack: step.endsWith("writeback") });
        afterCheck = async () => {
          const now = (await loadSwitch(reads, sw.kind)).enabled;
          summary.after = now;
          print(`${sw.label} reads ${onOff(now)} after the step.`);
          return now === target ? null : `${sw.label} reads ${onOff(now)}, not ${onOff(target)}`;
        };
      } else if (step === "pf-add") {
        const ip = deps.ip!;
        const view = await loadPortForwarding(reads);
        const clash = view.rules.find((r) => [PF_NAME, PF_NAME_EDITED].includes(r.name));
        if (clash) {
          nothingSent(`a rule named "${clash.name}" is already in the list; remove it first`);
          return { exitCode, file: null, bodies: [] };
        }
        // The target must be an address nothing uses: all four lists must have been read.
        const [facts, resv, list, lease, poolRead] = await Promise.all([
          loadLanFacts(reads),
          tryGet(reads, "IP_RESERVATION_LIST_GET"),
          tryGet(reads, "CLIENT_LIST_GET"),
          tryGet(reads, "CLIENT_LEASE_GET"),
          tryGet(reads, "DHCP_GET"),
        ]);
        const pool = poolRead && dhcpReadSchema.safeParse(poolRead.value);
        if (!pool?.success) {
          nothingSent("the DHCP pool could not be read");
          return { exitCode, file: null, bodies: [] };
        }
        const poolStart = ipv4ToInt(pool.data.start_ip);
        const poolEnd = ipv4ToInt(pool.data.end_ip);
        const ipN = ipv4ToInt(ip);
        const inPool =
          poolStart === null ||
          poolEnd === null ||
          ipN === null ||
          (ipN >= poolStart && ipN <= poolEnd);
        const resvRead = resv && reservationListResultSchema.safeParse(resv.value);
        const listRead = list && clientListResultSchema.safeParse(list.value);
        const leaseRead = lease && clientLeaseResultSchema.safeParse(lease.value);
        if (!facts.known || !facts.lan || !resvRead?.success || !listRead?.success) {
          nothingSent("the LAN, the reservations or the client list could not be read");
          return { exitCode, file: null, bodies: [] };
        }
        if (!leaseRead?.success) {
          nothingSent("the DHCP leases could not be read");
          return { exitCode, file: null, bodies: [] };
        }
        const why = !inNetwork(ip, facts.lan)
          ? "is outside the Deco's network"
          : facts.decoIps.has(ip)
            ? "belongs to a Deco"
            : inPool
              ? "is inside the DHCP pool, where the Deco may hand it to a device"
              : hostIps().has(ip)
                ? "is this computer's address"
                : resvRead.data.reservation_list.some((r) => r.ip === ip)
                  ? "is in an Address Reservation"
                  : listRead.data.client_list.some((c) => c.ip === ip)
                    ? "belongs to a client the Deco lists"
                    : leaseRead.data.client_lease.some((l) => l.ip === ip)
                      ? "is leased to a device"
                      : null;
        if (why) {
          nothingSent(`--ip ${ip} ${why}; pick an address nothing uses`);
          return { exitCode, file: null, bodies: [] };
        }
        print(
          `--ip ${ip} is in the LAN and not reserved, listed, leased, a Deco or this computer ` +
            `(${resvRead.data.reservation_list.length} reservations, ${listRead.data.client_list.length} clients, ${leaseRead.data.client_lease.length} leases checked).`,
        );
        const fields: PfFields = pfFieldsSchema.parse({
          name: PF_NAME,
          protocol: "tcp",
          externalPort: PF_PORT,
          internalIp: ip,
          internalPort: PF_PORT,
        });
        const knownIds = new Set(view.rules.map((r) => r.id));
        summary.ip = ip;
        started = await addPortForward(svc, fields);
        afterCheck = async () => {
          const items = await rawList("PORT_FORWARDING_LIST_GET", "port_forwarding_list");
          const mine = items.find(
            (x) =>
              !knownIds.has(String(x.port_forwarding_id)) &&
              x.internal_ip === ip &&
              String(x.external_port) === PF_PORT,
          );
          if (!mine) return "the new rule is not in the list";
          const newId = String(mine.port_forwarding_id);
          summary.ruleId = newId;
          // The M4's item shape (does it carry external_ip, enable?): only our own throwaway rule.
          summary.itemShape = mine;
          print(`new rule id ${newId}; the item as the Deco stores it:`);
          print(JSON.stringify(mine));
          return null;
        };
      } else if (step === "pf-edit" || step === "pf-remove") {
        const id = pfOpen!.ruleId as string;
        const ip = pfOpen!.ip as string;
        const { rule } = await ourRule(
          id,
          ip,
          step === "pf-edit" ? [PF_NAME] : [PF_NAME, PF_NAME_EDITED],
        );
        if (!rule) {
          nothingSent(
            `rule ${id} is not in the list as our throwaway rule any more; check Port Forwarding in the Deco app`,
          );
          return { exitCode, file: null, bodies: [] };
        }
        summary.ruleId = id;
        if (step === "pf-edit") {
          started = await editPortForward(svc, {
            id,
            name: PF_NAME_EDITED,
            protocol: rule.protocol as PfFields["protocol"],
            externalPort: rule.externalPort,
            internalIp: rule.internalIp,
            internalPort: rule.internalPort,
          });
          afterCheck = async () => {
            const after = (await ourRule(id, ip, [PF_NAME_EDITED])).rule;
            return after ? null : `rule ${id} does not read back as "${PF_NAME_EDITED}"`;
          };
        } else {
          started = await removePortForward(svc, { id });
          afterCheck = async () => {
            const view = await loadPortForwarding(reads);
            return view.rules.some((r) => r.id === id) ? `rule ${id} is still in the list` : null;
          };
        }
      } else if (step === "pf-restore-check") {
        const view = await loadPortForwarding(reads);
        print(`Port Forwarding list (${view.rules.length} of ${view.maxCount}):`);
        for (const r of view.rules) {
          print(
            `  ${r.name || "(no name)"}  ${r.protocol}  ${r.externalPort} -> ${r.internalIp}:${r.internalPort}`,
          );
        }
        const left = view.rules.filter((r) => [PF_NAME, PF_NAME_EDITED].includes(r.name));
        summary.rules = view.rules.length;
        summary.leftBehind = left.length;
        if (left.length > 0) {
          exitCode = 1;
          print(`Our throwaway rule is still in the list (${left.length}): run --step pf-remove.`);
        } else {
          print("The list holds no deco-panel-test rule: back to how it was.");
        }
      } else if (step === "route-add") {
        const gateway = deps.gateway!;
        const view = await loadStaticRoutes(reads);
        const clash = view.routes.find(
          (r) => [ROUTE_NAME, ROUTE_NAME_EDITED].includes(r.name) || r.ip === ROUTE_NET.ip,
        );
        if (clash) {
          nothingSent(`a route to ${ROUTE_NET.ip} or named "${clash.name}" is already in the list`);
          return { exitCode, file: null, bodies: [] };
        }
        const known = new Set(view.routes.map((r) => r.id));
        // ROUTE_NET is a documentation network, outside private space: the services want the word.
        const fields = {
          ...routeFieldsSchema.parse({ name: ROUTE_NAME, ...ROUTE_NET, gateway }),
          confirm: ROUTE_CONFIRM,
        };
        summary.gateway = gateway;
        started = await addStaticRoute(svc, fields);
        afterCheck = async () => {
          const items = await rawList("ROUTE_STATIC_LIST_GET", "route_static_list");
          const mine = items.find((x) => !known.has(String(x.id)) && x.ip === ROUTE_NET.ip);
          if (!mine) return "the new route is not in the list";
          const newId = String(mine.id);
          summary.routeId = newId;
          const raw = mine.name;
          summary.nameReadsBack =
            raw === ROUTE_NAME ? "plain" : raw === b64(ROUTE_NAME) ? "base64" : "other";
          summary.itemShape = mine;
          print(`new route id ${newId}; the item as the Deco stores it:`);
          print(JSON.stringify(mine));
          print(
            `We sent the name as plain text. It reads back ${summary.nameReadsBack === "other" ? `as something else: ${JSON.stringify(raw)}` : summary.nameReadsBack === "plain" ? "plain: the app's encoding (plain) is right on the M4" : "base64: switch routeParams() in features/lan/body.ts to base64 (lan.md open question)"}.`,
          );
          return null;
        };
      } else {
        // route-edit | route-remove
        const id = routeOpen!.routeId as string;
        const gateway = routeOpen!.gateway as string;
        const { route } = await ourRoute(
          id,
          gateway,
          step === "route-edit" ? [ROUTE_NAME] : [ROUTE_NAME, ROUTE_NAME_EDITED],
        );
        if (!route) {
          nothingSent(
            `route ${id} is not in the list as our throwaway route any more; check Static Routing in the Deco app`,
          );
          return { exitCode, file: null, bodies: [] };
        }
        summary.routeId = id;
        if (step === "route-edit") {
          started = await editStaticRoute(svc, {
            id,
            name: ROUTE_NAME_EDITED,
            ip: route.ip,
            mask: route.mask,
            gateway: route.gateway,
            confirm: ROUTE_CONFIRM,
          });
          afterCheck = async () => {
            const after = (await ourRoute(id, gateway, [ROUTE_NAME_EDITED])).route;
            return after ? null : `route ${id} does not read back as "${ROUTE_NAME_EDITED}"`;
          };
        } else {
          started = await removeStaticRoute(svc, { id });
          afterCheck = async () => {
            const view = await loadStaticRoutes(reads);
            return view.routes.some((r) => r.id === id) ? `route ${id} is still in the list` : null;
          };
        }
      }
    } catch (err) {
      if (err === DRY_RUN) {
        print("dry run: nothing was written");
        print("session released");
        return { exitCode: 0, file: null, bodies: will };
      }
      if (session.status().state === "login_locked") {
        print(LOCK_MESSAGE);
        stop("the Deco rejected the login");
      } else if (err instanceof GateRefusedError) {
        stop(`refused by the gate (${err.reason}): ${err.message}`);
      } else {
        stop(
          `could not read the Deco: ${err instanceof ReadsUnavailableError ? err.message : redact(err)}`,
        );
      }
      return { exitCode, file: null, bodies: [] };
    }

    if (started === null) {
      // pf-restore-check: read only.
      const file = deps.dryRun
        ? null
        : writeRecord(outDir, startedAt, step, { firmware, ...summary });
      if (file) print(`results: ${file}`);
      print("session released");
      return { exitCode, file, bodies: [] };
    }
    if (!started.ok) {
      stop(`refused (${started.reason ?? started.kind}): ${started.error}`);
      return { exitCode, file: null, bodies: [] };
    }
    const [done] = await started.finished;
    job = done ? { id: done.id, state: done.state, error: done.error } : null;
    print(`job ${job?.id}: ${job?.state}${job?.error ? ` - ${job.error}` : ""}`);
    if (job?.state !== "done") stop("the job did not finish as done");
    // Waits out the post-write lock (probes no faster than the gap in limits.ts).
    await realGate.settled();
    if (policyRepo.stopped(deps.db) && job?.state === "done")
      stop("writes were stopped by the gate");
    try {
      const problem = await afterCheck!();
      if (problem && job?.state === "done") stop(problem);
    } catch (err) {
      stop(`the read after the step failed (${redact(err)}); check the Deco by hand`);
    }
  } finally {
    // Every job this run queued finishes while the session and the database are still open.
    await settleRun({ gate: realGate, halt: haltIfSent, print });
    // Always let go of the Deco's one admin session.
    await session.close();
    offInterrupt();
    // A stop held back while a job of this run was moving (it would have refused it).
    const halted = haltIfSent.flush();
    if (halted) print(halted);
  }

  const file = writeRecord(outDir, startedAt, step, {
    firmware,
    write: sentWrite,
    bodies: sentBodies,
    job,
    ...summary,
  });
  if (exitCode !== 0) print(RUNBOOK);
  print(`results: ${file}`);
  print("session released");
  return { exitCode, file, bodies: sentBodies };
}

async function main(): Promise<void> {
  const args = process.argv;
  const arg = (name: string) => {
    const at = args.indexOf(name);
    return at === -1 ? undefined : args[at + 1];
  };
  loadDotEnv();
  const env = parseEnv();
  registerSecrets(env);
  if (env.DECO_MODE !== "live") {
    console.log("live:lan talks to the real Deco: set DECO_MODE=live. Refusing to run.");
    process.exitCode = 2;
    return;
  }
  const db = openDb(env.DATA_DIR, env.MIGRATIONS_DIR, dbFileFor("live"));
  try {
    const { exitCode } = await runLan({
      env,
      db,
      step: arg("--step"),
      ip: arg("--ip"),
      gateway: arg("--gateway"),
      yes: args.includes("--yes"),
      dryRun: args.includes("--dry-run"),
      outDir: join(env.DATA_DIR, "lan-verify"),
    });
    process.exitCode = exitCode;
  } finally {
    closeDb(db);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err: unknown) => {
    console.error(redact(err));
    process.exitCode = 1;
  });
}
