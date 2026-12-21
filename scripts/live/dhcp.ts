// live:dhcp -- the guarded LAN writes, ONE step per run, built by the same feature services the
// panel's LAN IP and DHCP Server screens use (features/lan/dhcp.ts, lanIp.ts), so a run proves
// the UI's bodies and their guards. This script builds no body of its own. Body source:
// docs/protocol/lan.md sections 6 and 8 (app-derived, never run on any Deco).
//
//   vp run live:dhcp -- --step <step> --link ethernet --confirm <word> --yes [--dry-run]
//     --step dhcp-writeback    DHCP_SET with the values of a fresh read (nothing should change)
//                              --confirm dhcp
//     --step dhcp-dns --dns1 <ip> [--dns2 <ip>]   Primary (and Secondary) DNS; the pool stays.
//                              --confirm dhcp. A kept change is recorded in data/dhcp-verify/.
//     --step dhcp-dns-restore  the DNS values before the last kept dhcp-dns (--confirm dhcp)
//     --step lan-ip-writeback  LAN_IP_SET with the current ip and mask (nothing should change)
//                              --confirm lan-ip
//   There is no step that changes the LAN IP. Run the steps in this order, one run each, each
//   with explicit approval. --dry-run logs in once, only reads, and prints the exact body.
//
//   needs DECO_MODE=live, DECO_HOST, DECO_EMAIL, DECO_PASSWORD; close the Deco app first; the
//   panel host on Ethernet; the user at home; no panel server running. A real run needs --yes
//   (the go-ahead), --confirm <the registry word> and --link ethernet.
//
// Safety: DHCP_SET and LAN_IP_SET are disruptive, guarded and `inferred`. This script sends
// nothing unless the step's opcode is in ENABLED_GUARDED (src/server/deco/denylist.ts), which
// needs the user's written approval (docs/safety.md); without it a real run does not even log
// in (only --dry-run logs in, and only to read, and says the opcode is not enabled). Writes go
// through the write gate: snapshot, typed word, the range and network checks (this computer's
// networks are passed to the gate), rollback watch with the connectivity check, send, wait out the
// lock, verify, audit. After the step it prints what changed and asks Keep or Revert; no answer
// lets the gate's timer revert. One login attempt, never retried; the session is released at
// the end.

import { readFileSync } from "node:fs";
import { createInterface } from "node:readline/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { LAN_MASKS, inNetwork, isPublicUnicast } from "../../src/shared/lanRules.ts";
import { dhcpFieldsSchema, type DhcpFields } from "../../src/shared/schemas/dhcp.ts";
import { closeDb, dbFileFor, openDb, type Db } from "../../src/server/db/client.ts";
import { ENABLED_GUARDED } from "../../src/server/deco/denylist.ts";
import { createLivePort } from "../../src/server/deco/port.ts";
import { EXPECTED_FIRMWARE, getEntry } from "../../src/server/deco/registry.ts";
import {
  DecoSession,
  sessionConfigFromEnv,
  type SessionDeps,
} from "../../src/server/deco/session.ts";
import { loadDotEnv, parseEnv, type Env } from "../../src/server/env.ts";
import { isIpv4, type Probe } from "../../src/server/features/connectivity/connectivity.ts";
import { createSystemProbe } from "../../src/server/features/connectivity/probe.ts";
import type { Started } from "../../src/server/features/ipv6/ipv6.ts";
import { loadLanFacts } from "../../src/server/features/lan/common.ts";
import { loadDhcp, saveDhcp } from "../../src/server/features/lan/dhcp.ts";
import { loadLanIp, saveLanIp } from "../../src/server/features/lan/lanIp.ts";
import { createReads, ReadsUnavailableError } from "../../src/server/features/reads.ts";
import { createGate, type Gate } from "../../src/server/gate/jobs.ts";
import type { HostNet } from "../../src/server/gate/lanBody.ts";
import { createLockout } from "../../src/server/gate/lockout.ts";
import { GateRefusedError, policyRepo } from "../../src/server/gate/policy.ts";
import { rollbackWindows } from "../../src/server/gate/rollback.ts";
import { limits } from "../../src/server/limits.ts";
import { writeJobsRepo } from "../../src/server/repos/writeJobsRepo.ts";
import { redact, registerSecrets } from "../../src/server/log.ts";
import { localHostNets } from "../../src/server/hostNets.ts";
import { loginLockRepo } from "../../src/server/repos/loginLockRepo.ts";
import { LOCK_MESSAGE } from "./snapshot.ts";
import { liveDbRefusal, panelServerProbe } from "./lib/preflight.ts";
import { isRec, jobDone, openRecord, readRecords, writeRecord, type Rec } from "./lib/records.ts";
import { forwardSigint, onInterrupt, settleRun, stopAfterSend } from "./lib/stop.ts";
import { keepOrRevert, liveConnectivityCheck } from "./lib/watch.ts";
import { ipv4Down } from "./lib/ipv4State.ts";

export const STEPS = [
  "dhcp-writeback",
  "dhcp-dns",
  "dhcp-dns-restore",
  "lan-ip-writeback",
] as const;
export type Step = (typeof STEPS)[number];

export const RUNBOOK =
  "The LAN write did not finish cleanly. The panel stops writes if any was sent. Check the Deco app -> " +
  "More -> Advanced -> DHCP Server (Primary DNS, Secondary DNS, Start IP, End IP) and LAN IP and " +
  "set them back there; a device may need to reconnect. Don't retry the write.";

type Dns = { dns1: string; dns2: string };
const dnsOf = (r: Rec | undefined, key: string): Dns | undefined => {
  const v = r?.[key];
  return isRec(v) && typeof v.dns1 === "string" && typeof v.dns2 === "string"
    ? { dns1: v.dns1, dns2: v.dns2 }
    : undefined;
};

// The DNS servers docs/capabilities.md last recorded for the DHCP server: a Device facts row
// "DHCP DNS (last recorded)" whose value reads `Primary <ip|auto> / Secondary <ip|auto>`.
export function recordedDns(capabilities: string): Dns | undefined {
  const m =
    /^\|\s*DHCP DNS \(last recorded\)\s*\|\s*Primary\s+(\S+)\s*\/\s*Secondary\s+(\S+?)\s*\|/im.exec(
      capabilities,
    );
  const one = (v: string) => (v.toLowerCase() === "auto" ? "" : v);
  return m ? { dns1: one(m[1]!), dns2: one(m[2]!) } : undefined;
}

export type DhcpDeps = {
  env: Env;
  // Tests: whether a panel server is running (default: its port on this host answers).
  panelRunning?: () => Promise<boolean>;
  // The LIVE database (dbFileFor("live")); tests pass a temp one.
  db: Db;
  step?: string;
  dns1?: string;
  dns2?: string;
  makeSession?: () => DecoSession;
  // The go-ahead. The registry word of the write is separate (--confirm).
  yes?: boolean;
  confirm?: string;
  dryRun?: boolean;
  // Required for a real write: --link ethernet.
  link?: string;
  // Answers a question; `signal` aborts it once the gate has decided on its own.
  ask?: (question: string, signal?: AbortSignal) => Promise<string>;
  // This computer's networks (default: its real interfaces).
  hostNets?: () => HostNet[];
  outDir?: string;
  capabilitiesFile?: string;
  now?: () => number;
  print?: (line: string) => void;
  // The connectivity check's probes (ping and DNS from this host). Tests inject one.
  probe?: Probe;
  // Tests only: the guarded opcodes treated as enabled, instead of ENABLED_GUARDED.
  enabledGuarded?: ReadonlySet<number>;
};

export type DhcpResult = { exitCode: number; file: string | null; bodies: unknown[] };

const DRY_RUN = Symbol("dry-run");

export async function runDhcp(deps: DhcpDeps): Promise<DhcpResult> {
  const print = (line: string) => (deps.print ?? console.log)(redact(line));
  const now = deps.now ?? Date.now;
  const outDir = deps.outDir ?? join("data", "dhcp-verify");
  const refuse = (why: string): DhcpResult => {
    print(`Refusing to run: ${why}`);
    return { exitCode: 2, file: null, bodies: [] };
  };

  const step = deps.step as Step | undefined;
  if (!step || !STEPS.includes(step)) return refuse(`pass --step ${STEPS.join("|")}.`);
  if (step === "dhcp-dns") {
    if (!deps.dns1 || !isIpv4(deps.dns1)) return refuse("--step dhcp-dns needs --dns1 <IPv4>.");
    if (deps.dns2 !== undefined && !isIpv4(deps.dns2)) {
      return refuse("--dns2 is not an IPv4 address.");
    }
  } else if (deps.dns1 !== undefined || deps.dns2 !== undefined) {
    return refuse("--dns1 and --dns2 belong to --step dhcp-dns only.");
  }
  if (deps.env.DECO_MODE !== "live") return refuse("set DECO_MODE=live.");
  const writeName = step === "lan-ip-writeback" ? "LAN_IP_SET" : "DHCP_SET";
  const entry = getEntry(writeName);
  if (!entry) return refuse(`${writeName} is not in the registry.`);
  const guardedOn = (deps.enabledGuarded ?? ENABLED_GUARDED).has(entry.opcode);
  if (!deps.dryRun) {
    if (!deps.yes) {
      return refuse(
        "pass --yes to send this step (run it with --dry-run first: it logs in once and prints the exact body without sending).",
      );
    }
    if (deps.confirm !== entry.confirmWord) {
      return refuse(`pass --confirm ${entry.confirmWord} (the registry word of ${writeName}).`);
    }
    if (deps.link !== "ethernet") {
      return refuse("pass --link ethernet: this disruptive write is never run over Wi-Fi.");
    }
    // The gate, the port and the session each check this again; nothing here lifts it.
    if (!guardedOn) {
      return refuse(
        `${writeName} (0x${entry.opcode.toString(16)}) is not in ENABLED_GUARDED (src/server/deco/denylist.ts); that needs the user's written approval. Nothing was sent.`,
      );
    }
  }
  const stopped = policyRepo.stopped(deps.db);
  if (stopped) return refuse(`writes are stopped (job ${stopped.jobId}: ${stopped.reason}).`);
  if (loginLockRepo.get(deps.db).locked) return refuse("logins are locked; see the runbook.");

  // dhcp-dns-restore needs what the last kept dhcp-dns started from; a second dhcp-dns before
  // that would lose the original values.
  // (A restore that was reverted or failed has not undone the change.)
  const recs = readRecords(outDir).filter(
    (r) => r.step !== "dhcp-dns-restore" || r.decision === "kept",
  );
  const kept = (r: Rec) =>
    jobDone(r) && r.decision === "kept" && dnsOf(r, "dnsBefore") !== undefined;
  const open = openRecord(recs, "dhcp-dns", "dhcp-dns-restore", kept);
  if (step === "dhcp-dns" && open) {
    return refuse("a kept dhcp-dns is not restored yet: run --step dhcp-dns-restore first.");
  }
  if (step === "dhcp-dns-restore" && !open) {
    return refuse(`no kept dhcp-dns record in ${outDir} to undo; run --step dhcp-dns first.`);
  }
  // Another run's jobs are never resumed here, and one writer at a time.
  const busy = await liveDbRefusal(deps.db, deps.panelRunning ?? panelServerProbe(deps.env));
  if (busy) return refuse(busy);

  const nets = deps.hostNets ?? localHostNets;
  const session =
    deps.makeSession?.() ??
    new DecoSession({
      db: deps.db,
      config: sessionConfigFromEnv(deps.env),
      enabledGuarded: deps.enabledGuarded,
    } satisfies SessionDeps);
  const inner = createLivePort(session, deps.enabledGuarded);
  const reads = createReads({ port: inner, session: { status: () => session.status() }, now });
  const lockout = createLockout();
  const probe = deps.probe ?? createSystemProbe();
  const realGate: Gate = createGate({
    db: deps.db,
    mode: "live",
    port: inner,
    session,
    lockout,
    enabledAreas: ["lan"],
    allowUnverified: true,
    enabledGuarded: deps.enabledGuarded,
    holdFullWhenNeverClosed: true,
    hostNets: nets,
    connectivityCheck: liveConnectivityCheck(inner, lockout, probe),
  });

  const sentBodies: unknown[] = [];
  // When the write was handed to the gate (the first request goes out right after).
  let sentAt = now();
  const will: unknown[] = [];
  // Shows the exact body, then (unless this is a dry run) submits it.
  const gate: Pick<Gate, "submit" | "preflight"> = {
    preflight: (area) => realGate.preflight(area),
    submit(spec) {
      print(`will send ${spec.write} (0x${entry.opcode.toString(16)}):`);
      print(JSON.stringify(spec.body));
      will.push(spec.body);
      if (deps.dryRun) throw DRY_RUN;
      sentBodies.push(spec.body);
      sentAt = now();
      return realGate.submit(spec);
    },
  };

  const startedAt = now();
  let exitCode = 0;
  let firmware: string | null = null;
  let job: { id: number; state: string; error: string | null } | null = null;
  let decision: string | null = null;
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
  const nothingSent = (why: string): DhcpResult => {
    stop(`${why}; nothing sent`);
    return { exitCode: 1, file: null, bodies: [] };
  };
  const state = async () => {
    reads.invalidate("DHCP_GET", "LAN_IP_GET");
    const d = await inner.read("DHCP_GET");
    const l = await inner.read("LAN_IP_GET");
    const net = await inner.read("INTERNET_GET");
    // Lists a LAN write must leave alone and its revert cannot restore: counts and ids only.
    const listOf = async (op: string, key: string, id: string) => {
      const v = await inner.read(op);
      const list = isRec(v) && Array.isArray(v[key]) ? v[key].filter(isRec) : [];
      return {
        count: list.length,
        ids: list.map((x) =>
          typeof x[id] === "string" || typeof x[id] === "number" ? String(x[id]) : "",
        ),
      };
    };
    const lists = {
      reservations: await listOf("IP_RESERVATION_LIST_GET", "reservation_list", "ip"),
      portForwards: await listOf(
        "PORT_FORWARDING_LIST_GET",
        "port_forwarding_list",
        "port_forwarding_id",
      ),
      routes: await listOf("ROUTE_STATIC_LIST_GET", "route_static_list", "id"),
    };
    const dhcp = isRec(d) ? d : {};
    const lan = isRec(l) && isRec(l.lan_ip) ? l.lan_ip : {};
    const v4 = isRec(net) && isRec(net.ipv4) ? net.ipv4 : {};
    return {
      pool: { start: dhcp.start_ip, end: dhcp.end_ip, gateway: dhcp.gateway },
      dns: {
        dns1: typeof dhcp.dns1 === "string" ? dhcp.dns1 : "",
        dns2: typeof dhcp.dns2 === "string" ? dhcp.dns2 : "",
      },
      lan: { ip: lan.ip, mask: lan.mask },
      line: { dial_status: v4.dial_status, inet_status: v4.inet_status },
      lists,
    };
  };

  try {
    let before: Awaited<ReturnType<typeof state>>;
    let started: Started;
    let expectDns: Dns | null = null;
    try {
      // The first read logs in (the one login attempt of this run).
      before = await state();
      firmware = session.status().firmware;
      if (firmware !== EXPECTED_FIRMWARE) {
        return nothingSent(
          `the Deco's firmware is ${firmware ?? "unknown"}, not the verified ${EXPECTED_FIRMWARE}`,
        );
      }
      print(`Before: ${JSON.stringify(before)}`);
      print(
        guardedOn
          ? `${writeName} is in the enabled guarded tier.`
          : `${writeName} (0x${entry.opcode.toString(16)}) is NOT in ENABLED_GUARDED: a real run sends nothing (needs the user's written approval).`,
      );
      if (before.line.dial_status !== "connected" || before.line.inet_status !== "online") {
        return nothingSent(ipv4Down("before the step", before.line));
      }

      const confirm = deps.confirm ?? "";
      if (step === "lan-ip-writeback") {
        print(
          "lan-ip-writeback runs last: only after every other live:lan and live:dhcp step has been verified. It re-sends the LAN address the Deco already has; if the Deco moves, drops or rewrites its reservations, port forwards, routes or DHCP pool, a revert of the address cannot bring those back.",
        );
        const view = await loadLanIp(reads, nets);
        const mask = (LAN_MASKS as readonly string[]).find((m) => m === view.mask);
        if (!mask) return nothingSent(`the mask ${view.mask} is not one the panel offers`);
        started = await saveLanIp(
          { reads, gate, hostNets: nets },
          {
            settings: { ip: view.ip, mask: mask as (typeof LAN_MASKS)[number] },
            version: view.version,
            confirm,
          },
          { writeBack: true },
        );
      } else {
        const view = await loadDhcp(reads, nets);
        let settings: DhcpFields = view.settings;
        if (step === "dhcp-dns") {
          settings = { ...view.settings, dns1: deps.dns1!, dns2: deps.dns2 ?? view.settings.dns2 };
          if (JSON.stringify(settings) === JSON.stringify(view.settings)) {
            return nothingSent("those DNS servers are already set");
          }
          const recorded = recordedDns(
            readFileSync(
              deps.capabilitiesFile ?? join(import.meta.dirname, "../../docs/capabilities.md"),
              "utf8",
            ),
          );
          if (!recorded) {
            return nothingSent(
              'docs/capabilities.md has no "DHCP DNS (last recorded)" row to compare the DNS servers with',
            );
          }
          if (recorded.dns1 !== before.dns.dns1 || recorded.dns2 !== before.dns.dns2) {
            return nothingSent(
              "the Deco's DNS servers differ from the last recorded in docs/capabilities.md: the user may have changed them; ask why before changing them",
            );
          }
          const facts = await loadLanFacts(reads);
          if (!facts.known || !facts.lan) {
            return nothingSent(
              "the Deco units and the LAN could not be read, so the DNS servers cannot be checked",
            );
          }
          for (const dns of [deps.dns1!, deps.dns2].filter(
            (x): x is string => x !== undefined && x !== "",
          )) {
            if (!isPublicUnicast(dns) || inNetwork(dns, facts.lan) || facts.decoIps.has(dns)) {
              return nothingSent(
                `${dns} is not a public unicast address (this network, a Deco, private, loopback, link-local, multicast or broadcast addresses are refused)`,
              );
            }
          }
          // Only a DNS server the Deco itself already uses upstream (the line's own servers).
          for (const dns of [deps.dns1!, deps.dns2].filter(
            (x): x is string => x !== undefined && x !== "",
          )) {
            if (!facts.upstreamDns?.includes(dns)) {
              return nothingSent(
                `${dns} is not one of the DNS servers the Deco itself uses (LAN_IP_GET dns_server_ip, IPV4_GET dns1/dns2: ${facts.upstreamDns?.join(", ") ?? "not readable"}); a server it does not already use is refused`,
              );
            }
          }
          print(
            `Worst outcome: devices that reconnect during the test use ${deps.dns1} until their lease renews; a bad server means no name resolution for them.`,
          );
          summary.dnsBefore = before.dns;
        } else if (step === "dhcp-dns-restore") {
          const was = dnsOf(open, "dnsBefore")!;
          const set = dnsOf(open, "dnsSet")!;
          if (view.settings.dns1 !== set.dns1 || view.settings.dns2 !== set.dns2) {
            return nothingSent(
              "the DNS servers are not the ones the kept change set: they changed since; ask the user why before putting them back",
            );
          }
          settings = { ...view.settings, ...was };
          summary.dnsBefore = set;
        }
        const parsed = dhcpFieldsSchema.safeParse(settings);
        if (!parsed.success) {
          return nothingSent(`the settings are not valid (${parsed.error.issues[0]?.message})`);
        }
        expectDns = { dns1: settings.dns1, dns2: settings.dns2 };
        summary.dnsSet = expectDns;
        started = await saveDhcp(
          { reads, gate, hostNets: nets },
          { settings, version: view.version, confirm },
          { writeBack: step === "dhcp-writeback" },
        );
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

    if (!started.ok) {
      stop(`refused (${started.reason ?? started.kind}): ${started.error}`);
      return { exitCode, file: null, bodies: [] };
    }
    const ask =
      deps.ask ??
      (async (q: string, signal?: AbortSignal) => {
        const rl = createInterface({ input: process.stdin, output: process.stdout });
        forwardSigint(rl);
        try {
          return await rl.question(q, { signal });
        } finally {
          rl.close();
        }
      });
    const [done] = await started.finished;
    job = done ? { id: done.id, state: done.state, error: done.error } : null;
    print(`job ${job?.id}: ${job?.state}${job?.error ? ` - ${job.error}` : ""}`);
    if (job?.state !== "done") {
      stop("the job did not finish as done");
      return finish();
    }

    // The watch on the job: Keep / Revert (or `force`: revert at once), then check the
    // revert really finished and the line is up.
    const watch = async (force: boolean) => {
      const d = await keepOrRevert({
        db: deps.db,
        gate: realGate,
        jobId: job!.id,
        print,
        ask,
        readInternet: () => inner.read("INTERNET_GET"),
        forceRevert: force,
      });
      decision = d.state;
      print(`rollback state: ${String(d.state)}`);
      if (d.problem) stop(d.problem);
    };

    // Waits out the post-write lock (probes no faster than the gap in limits.ts).
    await realGate.settled();
    let after: Awaited<ReturnType<typeof state>>;
    try {
      after = await state();
    } catch (err) {
      stop(`the reads after the step failed (${redact(err)}); check the Deco by hand`);
      // The change cannot be judged, so it is undone now: leaving would strand the pending revert.
      await watch(true);
      return finish();
    }
    print(`After: ${JSON.stringify(after)}`);
    summary.before = before;
    summary.after = after;
    const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
    // Only what the step names may change.
    const judge = (now_: typeof after): string[] => {
      const unexpected = [
        ...(same(before.lan, now_.lan) ? [] : ["the LAN address"]),
        ...(same(before.pool, now_.pool) ? [] : ["the pool or the gateway"]),
        ...(same(now_.dns, expectDns ?? before.dns) ? [] : ["the DNS servers"]),
      ];
      for (const k of unexpected) print(`UNEXPECTED CHANGE: ${k} is not as the step set it`);
      if (!same(before.lists, now_.lists)) {
        print(
          "UNEXPECTED CHANGE: the reservation, port forwarding or static route list differs. A revert of this step cannot restore those lists: check Address Reservation, Port Forwarding and Static Routing in the Deco app.",
        );
        unexpected.push("the reservation, port forwarding or static route lists");
      }
      return unexpected;
    };
    let unexpected = judge(after);
    if (unexpected.length === 0) {
      // The Deco applies a LAN write late (6 s to under 3 min, job 63): never ask Keep until
      // lanLateApplyWaitMs after the send, then read and judge everything again. The Keep
      // window of a lan write (lanRollbackConfirmMs = that wait + rollbackConfirmMs) starts
      // after the post-write lock, so at least rollbackConfirmMs is left at the check; if it
      // is not, the change is reverted instead of kept unchecked.
      // From the first send as the gate stored it on the job row, not this script's own clock.
      const jobRow = writeJobsRepo.get(deps.db, job.id);
      const checkAt = (jobRow?.firstSentAt ?? sentAt) + limits.lanLateApplyWaitMs;
      const deadline = jobRow?.rollbackDeadline ?? null;
      if (deadline !== null && deadline - checkAt < limits.rollbackConfirmMs) {
        print(
          `Less than the usual Keep window would be left after the ${Math.round(limits.lanLateApplyWaitMs / 1000)} s late-apply check: reverting.`,
        );
        unexpected = ["the late-apply check could not run inside the Keep window"];
      } else {
        while (now() < checkAt) {
          await new Promise((r) =>
            setTimeout(r, Math.min(limits.lanLateWatchGapMs, Math.max(0, checkAt - now()))),
          );
        }
        try {
          after = await state();
        } catch (err) {
          stop(`the late-apply check failed to read the Deco (${redact(err)}); check it by hand`);
          await watch(true);
          return finish();
        }
        print(
          `After (${Math.round(limits.lanLateApplyWaitMs / 1000)} s after the send): ${JSON.stringify(after)}`,
        );
        summary.after = after;
        unexpected = judge(after);
      }
    }
    if (unexpected.length > 0) {
      stop(`${unexpected.join(", ")} not as the step set; reverting`);
      // Never kept: the change is undone at once.
      await watch(true);
      return finish();
    }
    if (after.line.dial_status !== "connected" || after.line.inet_status !== "online") {
      stop(ipv4Down("after the step", after.line));
    }
    if (step === "dhcp-dns" || step === "dhcp-dns-restore") {
      print(
        `Before you answer: reconnect one test device (turn its Wi-Fi off and on, or renew its lease) and check its network details show Primary DNS ${expectDns?.dns1 || "(automatic)"}${expectDns?.dns2 ? ` and Secondary ${expectDns.dns2}` : ""}. You have about ${Math.round(Math.max(0, (writeJobsRepo.get(deps.db, job.id)?.rollbackDeadline ?? now() + rollbackWindows("DHCP_SET").confirmMs) - now()) / 1000)} s; answer keep only if it did, revert (or no answer) puts the old DNS back.`,
      );
    }
    // Keep or Revert. The gate's timer reverts if nobody answers.
    await watch(false);
    return finish();
  } finally {
    // Every job this run queued (an undo included) finishes while the session and the database
    // are still open; a change still waiting for Keep or Revert is reverted and writes stop.
    await settleRun({ gate: realGate, halt: haltIfSent, print });
    // Always let go of the Deco's one admin session.
    await session.close();
    offInterrupt();
    // A stop held back while a revert was pending (it would have refused the revert).
    const halted = haltIfSent.flush();
    if (halted) print(halted);
  }

  // Writes the record: the bodies, the job, the answer, before and after (no secret, no MAC).
  function finish(): DhcpResult {
    const file = writeRecord(outDir, startedAt, step!, {
      link: deps.link,
      firmware,
      write: writeName,
      bodies: sentBodies,
      job,
      decision,
      ...summary,
    });
    if (exitCode !== 0) print(RUNBOOK);
    print(`results: ${file}`);
    print("session released");
    return { exitCode, file, bodies: sentBodies };
  }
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
    console.log("live:dhcp talks to the real Deco: set DECO_MODE=live. Refusing to run.");
    process.exitCode = 2;
    return;
  }
  const db = openDb(env.DATA_DIR, env.MIGRATIONS_DIR, dbFileFor("live"));
  try {
    const { exitCode } = await runDhcp({
      env,
      db,
      step: arg("--step"),
      dns1: arg("--dns1"),
      dns2: arg("--dns2"),
      yes: args.includes("--yes"),
      confirm: arg("--confirm"),
      dryRun: args.includes("--dry-run"),
      link: arg("--link"),
      outDir: join(env.DATA_DIR, "dhcp-verify"),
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
