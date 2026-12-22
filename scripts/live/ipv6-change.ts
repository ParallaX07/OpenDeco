// live:ipv6-change -- ONE real IPv6 change per run, built by the same code the
// panel's IPv6 screen uses (features/ipv6: settingsFromRead, buildSetBody,
// saveSettings), so a run proves the UI's bodies. Body source:
// docs/protocol/ipv6.md.
//
//   vp run live:ipv6-change --step off --link ethernet --confirm ipv6 [--yes] [--dry-run]
//   vp run live:ipv6-change --step on --allow-ipv6-on ...   (off -> on with the last on-snapshot's settings)
//                          REFUSED without --allow-ipv6-on: turning IPv6 on took this line's IPv4
//                          PPPoE offline on 19 Dec 2026. The flag needs the user's explicit
//                          go-ahead that names the outage risk, and a watched run (below).
//   vp run live:ipv6-change --step assigned --to <slaac|dhcpv6> ...
//   vp run live:ipv6-change --step pd-off ...                  Prefix Delegation off
//   vp run live:ipv6-change --step dns-manual --dns1 <v6> [--dns2 <v6>] ...   manual DNS Address
//   vp run live:ipv6-change --step get-addr --to <stateful|stateless|non_address> ...
//   vp run live:ipv6-change --step assigned-other --to <nd_proxy|rdnss> ...
//   (a body with a shape that never ran on the M4 is refused unless --allow-shape <name> names it;
//   the dry run lists the names. These four steps are CYCLES, see below.)
//
//   needs DECO_MODE=live, DECO_HOST, DECO_EMAIL, DECO_PASSWORD; close the Deco
//   app first; the panel host on Ethernet; the user at home; no panel server running.
//
// Steps (each needs the Deco to be in the state shown):
//   off       on  -> off   {enable_ipv6:false}
//   on        off -> on    the settings of the newest saved IPV6_GET with IPv6 on
//                          (SQLite snapshots; no such snapshot = refused). One job, two
//                          requests: {enable_ipv6, wan} then the full body (fw 1.8.2 order)
//   assigned  on  -> on    only lan.assigned_type changes. One job, two requests.
//   pd-off, dns-manual, get-addr, assigned-other   (on -> on) ONE run is a whole cycle:
//             1. read IPV6_GET (the original) and INTERNET_GET (IPv4 must be connected + online)
//             2. write the change (the same saveSettings the panel calls), read back, check IPv4
//             3. Revert the change job: the gate sends its snapshot back as its own rollback
//                job (precondition, stop on failure, connectivity check), read back, check IPv4
//             4. the final read must map to exactly the original settings
//             Any anomaly (a failed job, a read-back that differs, IPv4 not connected and
//             online, a read that fails) ends the run as STOPPED at once: no retry, no
//             second restore attempt. The runbook then says how to set it back by hand.
//             The bodies are docs/protocol/ipv6.md's app-derived ones (none ran on hardware
//             before), so each needs --allow-shape (the dry run says which).
//
// Safety: IPV6_SET is disruptive, guarded and watched (registry `rollback`). It goes through
// the write gate (snapshot, typed confirmation word, expectedBefore, send, verify the keys
// sent, audit). After the LAST request of a step the script asks Keep or Revert; a failed
// connectivity check, "revert" or no answer sends the pre-change IPv6 state back (the gate's
// own job; a cycle step reverts its change itself, after its own checks). A failed verify
// sends the snapshot back and stops all writes, and so does any STOPPED run that sent a write
// (scripts/live/lib/stop.ts; a stop is held back until a pending revert has run). One
// login attempt at a time, never retried (a rejection sets the persisted
// login lock, which blocks every later login). The session is not singleLogin:
// after an idle release, lock probes and the post-step reads may log in again,
// each one guarded by that lock. After the step the script waits out the lock
// and reads INTERNET_GET and IPV6_GET again; those reads must succeed and IPv4 must still
// be connected and online, or the run ends as STOPPED. Run by the orchestrating
// session only, with the user present.

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline/promises";
import { pathToFileURL } from "node:url";
import {
  GET_ADDR_TYPES,
  VERIFIED_ASSIGNED_TYPES,
  ipv6ReadSchema,
  ipv6SettingsSchema,
  settingsSummary,
  type Ipv6Settings,
} from "../../src/shared/schemas/ipv6.ts";
import { closeDb, dbFileFor, openDb, type Db } from "../../src/server/db/client.ts";
import { createLivePort } from "../../src/server/deco/port.ts";
import { getEntry } from "../../src/server/deco/registry.ts";
import { limits } from "../../src/server/limits.ts";
import {
  DecoSession,
  sessionConfigFromEnv,
  type SessionDeps,
} from "../../src/server/deco/session.ts";
import { loadDotEnv, parseEnv, type Env } from "../../src/server/env.ts";
import { buildSetBody } from "../../src/server/features/ipv6/body.ts";
import { weakIpv6Shapes } from "../../src/server/gate/ipv6Body.ts";
import {
  OFF_DEFAULTS,
  restoreBodies as gateRestoreBodies,
  saveSettings,
  versionOf,
  settingsFromRead,
} from "../../src/server/features/ipv6/ipv6.ts";
import { createReads, ReadsUnavailableError } from "../../src/server/features/reads.ts";
import { createSystemProbe } from "../../src/server/features/connectivity/probe.ts";
import type { Probe } from "../../src/server/features/connectivity/connectivity.ts";
import { createGate } from "../../src/server/gate/jobs.ts";
import { createLockout } from "../../src/server/gate/lockout.ts";
import { policyRepo } from "../../src/server/gate/policy.ts";
import { rollbackWindows } from "../../src/server/gate/rollback.ts";
import { halfMinutes, longestRevertMs, revertTiming } from "../../src/shared/cadence.ts";
import { redact, registerSecrets } from "../../src/server/log.ts";
import { loginLockRepo } from "../../src/server/repos/loginLockRepo.ts";
import { snapshotsRepo } from "../../src/server/repos/snapshotsRepo.ts";
import { writeJobsRepo } from "../../src/server/repos/writeJobsRepo.ts";
import { Redactor } from "../fixtures/redact.ts";
import { RUNBOOK } from "./ipv6-writeback.ts";
import { LOCK_MESSAGE } from "./snapshot.ts";
import { liveDbRefusal, panelServerProbe } from "./lib/preflight.ts";
import { forwardSigint, onInterrupt, settleRun, stopAfterSend } from "./lib/stop.ts";
import { keepOrRevert, liveConnectivityCheck, type Ask } from "./lib/watch.ts";
import { ipv4Down } from "./lib/ipv4State.ts";

const stdinAsk: Ask = async (q, signal) => {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  forwardSigint(rl);
  try {
    return await rl.question(q, { signal });
  } finally {
    rl.close();
  }
};

export const SINGLE_STEPS = ["off", "on", "assigned"] as const;
// A cycle: change, read back, restore the original, read back (one run).
export const CYCLE_STEPS = ["pd-off", "dns-manual", "get-addr", "assigned-other"] as const;
export const STEPS = [...SINGLE_STEPS, ...CYCLE_STEPS] as const;
export type Step = (typeof STEPS)[number];
const isCycle = (s: Step) => (CYCLE_STEPS as readonly string[]).includes(s);
// Assigned Types that never ran on the M4 (the verified ones are the `assigned` step).
const OTHER_ASSIGNED = ["nd_proxy", "rdnss"] as const;

// The settings a cycle step changes `original` to, or why it cannot.
function cycleTarget(
  step: Step,
  original: Ipv6Settings,
  a: { to?: string; dns1?: string; dns2?: string },
): { ok: true; settings: Ipv6Settings } | { ok: false; why: string } {
  const no = (why: string) => ({ ok: false as const, why });
  if (step === "pd-off") {
    if (!original.prefixDelegation) return no("Prefix Delegation is already off; not a change");
    return { ok: true, settings: { ...original, prefixDelegation: false } };
  }
  if (step === "dns-manual") {
    if (!original.autoDns) return no("the DNS Address is already manual; not a change");
    return {
      ok: true,
      settings: { ...original, autoDns: false, dns1: a.dns1 ?? "", dns2: a.dns2 ?? "" },
    };
  }
  if (step === "get-addr") {
    const to = a.to as Ipv6Settings["getAddrType"];
    if (to === original.getAddrType) return no("Get IPv6 Address is already that; not a change");
    return { ok: true, settings: { ...original, getAddrType: to } };
  }
  const to = a.to as Ipv6Settings["assignedType"];
  if (to === original.assignedType) return no("the Assigned Type is already that; not a change");
  return { ok: true, settings: { ...original, assignedType: to } };
}

// What the read-back of a cycle's change must show (only what the step changed).
const changed = (step: Step, s: Ipv6Settings | null, want: Ipv6Settings): boolean =>
  s !== null &&
  (step === "pd-off"
    ? s.prefixDelegation === want.prefixDelegation
    : step === "dns-manual"
      ? !s.autoDns && s.dns1 === want.dns1
      : step === "get-addr"
        ? s.getAddrType === want.getAddrType
        : s.assignedType === want.assignedType);

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => v !== null && typeof v === "object" && !Array.isArray(v);

export type ChangeDeps = {
  env: Env;
  // Tests: whether a panel server is running (default: its port on this host answers).
  panelRunning?: () => Promise<boolean>;
  // The LIVE database (dbFileFor("live")); tests pass a temp one.
  db: Db;
  step?: string;
  to?: string;
  dns1?: string;
  dns2?: string;
  makeSession?: () => DecoSession;
  // Skips the prompt only. The word itself (--confirm) is always required.
  yes?: boolean;
  confirm?: string;
  dryRun?: boolean;
  // Required for a real write: --link ethernet.
  link?: string;
  // Names of IPv6 shapes below m4-verified (--allow-shape <name>, repeatable)
  // that this run may send. Without one, such a body is refused before anything
  // is sent: the gate here runs with allowUnverified, so this is the check.
  allowShapes?: string[];
  // Answers a question; `signal` aborts it once the gate has decided on its own.
  ask?: Ask;
  // The connectivity check's probes (ping and DNS from this host). Tests inject one.
  probe?: Probe;
  // --allow-ipv6-on: lets --step on turn IPv6 on from off. Needs the user's explicit
  // go-ahead that names the outage risk (19 Dec 2026).
  allowIpv6On?: boolean;
  outDir?: string;
  now?: () => number;
  print?: (line: string) => void;
};

export type ChangeResult = { exitCode: number; file: string | null; bodies: unknown[] };

// Outage before an automatic revert of a change that cuts the line. The countdown and
// the checks start once the hold after the write ends: at the cutoff when the control
// port stays open, after the full lockout window when it closes. A failing check reverts
// after its settle window; a check that cannot tell (an "unknown" step) does not, so the
// Keep/Revert deadline decides: that is the upper bound.
export function outageText(ownAccount = false): string {
  const s = (ms: number) => Math.round(ms / 1000);
  const w = rollbackWindows("IPV6_SET", ownAccount);
  // The same arithmetic as the panel's confirm text (src/shared/cadence.ts).
  const { soonest, usual } = revertTiming({
    cutoffMs: limits.lockNeverClosedCutoffMs,
    holdMaxMs: limits.postWriteLockoutMs,
    ...w,
  });
  const longest = halfMinutes(longestRevertMs({ confirmMs: w.confirmMs }));
  return `if the line goes down, the automatic revert is usually sent about ${soonest}-${usual} s after the write and at most about ${longest} minutes after it (if the Deco cannot be reached in that time, nothing is put back: fix it in the Deco app), plus about ${s(limits.wanPppoeSettleMs)} s to re-dial`;
}

export async function runIpv6Change(deps: ChangeDeps): Promise<ChangeResult> {
  const redactor = new Redactor();
  const print = (line: string) => (deps.print ?? console.log)(redact(line));
  const printJson = (v: unknown) => print(JSON.stringify(redactor.redact(v)));
  const now = deps.now ?? Date.now;
  const refuse = (why: string): ChangeResult => {
    print(`Refusing to run: ${why}`);
    return { exitCode: 2, file: null, bodies: [] };
  };

  const step = deps.step as Step | undefined;
  if (!step || !STEPS.includes(step)) return refuse(`pass --step ${STEPS.join("|")}.`);
  if (
    step === "assigned" &&
    !(VERIFIED_ASSIGNED_TYPES as readonly string[]).includes(deps.to ?? "")
  ) {
    return refuse(`--step assigned needs --to ${VERIFIED_ASSIGNED_TYPES.join("|")}.`);
  }
  if (step === "get-addr" && !(GET_ADDR_TYPES as readonly string[]).includes(deps.to ?? "")) {
    return refuse(`--step get-addr needs --to ${GET_ADDR_TYPES.join("|")}.`);
  }
  if (step === "assigned-other" && !(OTHER_ASSIGNED as readonly string[]).includes(deps.to ?? "")) {
    return refuse(`--step assigned-other needs --to ${OTHER_ASSIGNED.join("|")}.`);
  }
  if (step === "dns-manual" && !deps.dns1) return refuse("--step dns-manual needs --dns1 <IPv6>.");
  if (step !== "dns-manual" && (deps.dns1 || deps.dns2)) {
    return refuse("--dns1 and --dns2 belong to --step dns-manual only.");
  }
  if (deps.env.DECO_MODE !== "live") return refuse("set DECO_MODE=live.");
  if (step === "on" && !deps.allowIpv6On) {
    return refuse(
      "turning IPv6 on took this line's IPv4 PPPoE offline on 19 Dec 2026. --allow-ipv6-on lifts this, and needs the user's explicit go-ahead naming the outage risk.",
    );
  }
  if (!deps.dryRun && !deps.confirm) {
    return refuse("pass --confirm <word> (the registry word of IPV6_SET); there is no default.");
  }
  if (!deps.dryRun && deps.link !== "ethernet") {
    return refuse("pass --link ethernet: this guarded write is never run over Wi-Fi.");
  }
  const stopped = policyRepo.stopped(deps.db);
  if (stopped) return refuse(`writes are stopped (job ${stopped.jobId}: ${stopped.reason}).`);
  if (loginLockRepo.get(deps.db).locked) return refuse("logins are locked; see the runbook.");
  // Another run's jobs are never resumed here, and one writer at a time.
  const busy = await liveDbRefusal(deps.db, deps.panelRunning ?? panelServerProbe(deps.env));
  if (busy) return refuse(busy);

  const session =
    deps.makeSession?.() ??
    new DecoSession({ db: deps.db, config: sessionConfigFromEnv(deps.env) } satisfies SessionDeps);
  const inner = createLivePort(session);
  const reads = createReads({ port: inner, session: { status: () => session.status() }, now });
  const lockout = createLockout();
  const gate = createGate({
    db: deps.db,
    mode: "live",
    port: inner,
    session,
    lockout,
    enabledAreas: ["ipv6"],
    allowUnverified: true,
    holdFullWhenNeverClosed: true,
    connectivityCheck: liveConnectivityCheck(inner, lockout, deps.probe ?? createSystemProbe()),
  });

  const startedAt = now();
  let exitCode = 0;
  let firmware: string | null = null;
  let bodies: unknown[] = [];
  let jobs: { id: number; state: string; error: string | null }[] = [];
  let ipv4: { before?: unknown; after?: unknown; changed?: boolean; points?: unknown[] } = {};
  const points: { label: string; dial_status?: unknown; inet_status?: unknown; ip?: unknown }[] =
    [];
  let finalRead: unknown = null;
  // The newest step's job, which the gate watches.
  let lastJobId: number | null = null;
  const decisions: { jobId: number; state: string | null; reason: string | null }[] = [];
  // A cycle's original settings, for the manual restore note.
  let originalSettings: Ipv6Settings | null = null;
  const haltIfSent = stopAfterSend(deps.db, now, () => gate.createdIds());
  // Ctrl-C or kill: revert any pending change, persist the stop, let go of the session.
  const offInterrupt = onInterrupt({
    db: deps.db,
    gate: gate,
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
  // The IPv4 side of INTERNET_GET: PPPoE dial status and IP, to spot a re-dial.
  const ipv4Of = (v: unknown) => {
    const r = isObj(v) && isObj(v.ipv4) ? v.ipv4 : {};
    const info = isObj(r.ip_info) ? r.ip_info : {};
    return { dial_status: r.dial_status, inet_status: r.inet_status, ip: info.ip };
  };

  try {
    let readValue: unknown;
    try {
      readValue = (await reads.get("IPV6_GET")).value;
    } catch (err) {
      if (session.status().state === "login_locked") {
        print(LOCK_MESSAGE);
        stop("the Deco rejected the login");
      } else {
        stop(
          `could not read IPV6_GET: ${err instanceof ReadsUnavailableError ? err.message : redact(err)}`,
        );
      }
      return { exitCode, file: null, bodies: [] };
    }
    firmware = session.status().firmware;
    print("IPV6_GET (addresses redacted):");
    printJson(readValue);
    const read = ipv6ReadSchema.parse(readValue);

    // The settings the step asks for.
    let settings: Ipv6Settings;
    // Cycle steps only: what to put back, from this first read.
    let original: Ipv6Settings | null = null;
    const here = settingsFromRead(read);
    if (step === "off") {
      if (!read.enable_ipv6) return stopWith("IPv6 is already off; nothing to do");
      settings = { ...(here.settings ?? OFF_DEFAULTS), enabled: false };
    } else if (step === "on") {
      if (read.enable_ipv6) return stopWith("IPv6 is already on; nothing to do");
      const saved = snapshotsRepo.latestWhere(
        deps.db,
        getEntry("IPV6_GET")!.opcode,
        (j) => isObj(j) && j.enable_ipv6 === true,
      );
      const seed = saved ? settingsFromRead(ipv6ReadSchema.parse(saved.json)) : null;
      if (!seed?.settings) {
        return stopWith(
          "no saved IPV6_GET with IPv6 on (or it cannot be mapped): turn it on once in the Deco app, then snapshot",
        );
      }
      settings = seed.settings;
    } else if (step === "assigned") {
      if (!here.settings || !read.enable_ipv6) {
        return stopWith(
          `IPv6 must be on and readable for this step (${here.settings ? "" : here.note})`,
        );
      }
      settings = { ...here.settings, assignedType: deps.to as Ipv6Settings["assignedType"] };
      if (settings.assignedType === here.settings.assignedType) {
        return stopWith("the Assigned Type is already that; not a change");
      }
    } else {
      if (!here.settings || !read.enable_ipv6) {
        return stopWith(
          `IPv6 must be on and readable for this step (${here.settings ? "IPv6 is off" : here.note})`,
        );
      }
      original = here.settings;
      originalSettings = original;
      const target = cycleTarget(step, original, deps);
      if (!target.ok) return stopWith(target.why);
      settings = target.settings;
      // The same validation the panel's form and route apply (IPv6 addresses, DNS rules).
      const valid = ipv6SettingsSchema.safeParse(settings);
      if (!valid.success) return stopWith(valid.error.issues[0]?.message ?? "invalid settings");
    }

    const built = buildSetBody(settings, read);
    if (!built.ok) return stopWith(`the settings cannot be turned into a body (${built.why})`);
    bodies = built.bodies;
    // A cycle also restores: the same builder, from the original, on this read.
    const back = original ? buildSetBody(original, read) : null;
    if (back && !back.ok)
      return stopWith(`the original cannot be turned into a body (${back.why})`);
    const restoreBodies = back?.ok ? back.bodies : [];
    // The exact bodies the gate sends to undo the change (saveSettings' restore), when the
    // current state can be put back at all.
    let undoBodies: unknown[] = [];
    try {
      undoBodies = gateRestoreBodies(read);
    } catch {
      undoBodies = [];
    }
    // The gate below allows unverified shapes, so this script refuses them itself. A body
    // outside the app's template is never allowed, whatever --allow-shape names.
    const weak = [
      ...new Set(
        [...built.bodies, ...restoreBodies, ...undoBodies].flatMap((b) =>
          weakIpv6Shapes((b as { params: unknown }).params),
        ),
      ),
    ];
    const notAllowed = weak.filter(
      (x) => x === "outside-apk" || !(deps.allowShapes ?? []).includes(x),
    );
    if (notAllowed.length > 0) {
      print(`step ${step}: the bodies have shapes below m4-verified: ${weak.join(", ")}`);
      return {
        ...refuse(
          notAllowed.includes("outside-apk")
            ? "a body (the change or its undo) holds keys or values the Deco app never sends; it is never sent."
            : `shape(s) ${notAllowed.join(", ")} never ran on the M4; name each with --allow-shape <name> to send them (unverified).`,
        ),
        bodies,
      };
    }
    print(
      `step ${step}: ${built.bodies.length} request(s)${original ? " to change" : ""}, in order (addresses redacted):`,
    );
    for (const b of built.bodies) printJson(b);
    if (original) {
      print(`then ${restoreBodies.length} request(s) to put the original back:`);
      for (const b of restoreBodies) printJson(b);
    }
    if (deps.dryRun) {
      print("dry run: nothing was written");
      return { exitCode: 0, file: null, bodies };
    }

    print("IPV6_SET is disruptive: expect a possible WAN blip. Before you type the word:");
    print("  - the panel host is on Ethernet; you are at home; no panel server is running");
    print("  - the Deco app is closed during the run, but ready on a phone as the fallback");
    if (original)
      print("  - this run changes the setting AND puts it back, with no stop in between");
    print(`  - ${outageText()}`);
    if (!deps.yes) {
      const ask =
        deps.ask ??
        (async (q) => {
          const rl = createInterface({ input: process.stdin, output: process.stdout });
          forwardSigint(rl);
          try {
            return await rl.question(q);
          } finally {
            rl.close();
          }
        });
      if ((await ask("Type the --confirm word to send this: ")).trim() !== deps.confirm) {
        stop("not confirmed; nothing sent");
        return { exitCode: 2, file: null, bodies };
      }
    }

    // IPv4 must be connected and online at every point of a cycle.
    const checkIpv4 = async (label: string): Promise<boolean> => {
      try {
        const v = ipv4Of(await inner.read("INTERNET_GET"));
        points.push({ label, ...v });
        print(`IPv4 ${label}: ${JSON.stringify(v)}`);
        if (v.dial_status !== "connected" || v.inet_status !== "online") {
          stop(ipv4Down(label, v));
          return false;
        }
        return true;
      } catch (err) {
        stop(`INTERNET_GET failed ${label} (${redact(err)}); check the Deco by hand`);
        return false;
      }
    };
    // The same call the panel's POST /api/ipv6/settings makes.
    // One job per change, however many requests it sends (the gate orders them).
    const send = async (target: Ipv6Settings, base: unknown, label: string) => {
      const started = await saveSettings(
        { reads, gate },
        // The step's shape is named on the command line, with the user present: the same
        // acceptance the panel's "Send untested settings" box gives.
        {
          settings: target,
          version: versionOf(base),
          confirm: deps.confirm!,
          acceptUnverified: true,
        },
      );
      if (!started.ok) {
        stop(`${label} refused (${started.reason ?? started.kind}): ${started.error}`);
        return false;
      }
      if (started.warning) print(`WARNING: ${started.warning}`);
      const done = (await started.finished).map((j) => ({
        id: j.id,
        state: j.state,
        error: j.error,
      }));
      jobs.push(...done);
      for (const j of done)
        print(`${label} job ${j.id}: ${j.state}${j.error ? ` - ${j.error}` : ""}`);
      if (done.length !== 1 || done.some((j) => j.state !== "done")) {
        stop(`not every ${label} request finished as done`);
        return false;
      }
      lastJobId = done.at(-1)!.id;
      // The polite wait: the post-write lockout, before anything else is read.
      await gate.settled();
      return true;
    };

    if (original) {
      // A cycle starts only from a healthy IPv4 line.
      if (!(await checkIpv4("before the change"))) {
        return { exitCode, file: null, bodies };
      }
      if (!(await send(settings, read, "change"))) {
        // fall through to the record
      } else {
        try {
          const afterChange = await inner.read("IPV6_GET");
          print("IPV6_GET after the change (addresses redacted):");
          printJson(afterChange);
          const now = settingsFromRead(ipv6ReadSchema.parse(afterChange)).settings;
          if (!changed(step, now, settings)) {
            stop(
              "the read-back after the change does not show the change; the run stops here and sends nothing more",
            );
          } else if (await checkIpv4("after the change")) {
            // The change held. The original goes back as the gate's own undo of the
            // change job (Revert): one rollback job with the snapshot's bodies, its
            // precondition, stop-on-failure and the check after it. Never a second
            // forward job, whose own undo would re-send the change.
            const changeId = lastJobId!;
            const reverted = await gate.revertChanges(changeId).catch((err: unknown) => {
              stop(`the restore was refused (${redact(err)})`);
              return undefined;
            });
            await gate.settled();
            const undoId = writeJobsRepo.get(deps.db, changeId)?.rollbackJobId ?? null;
            const undo = undoId === null ? undefined : writeJobsRepo.get(deps.db, undoId);
            if (undo) jobs.push({ id: undo.id, state: undo.state, error: undo.error });
            if (!reverted || reverted.rollbackState !== "reverted") {
              if (reverted) stop("the gate had decided on the change before the restore");
            } else if (undo?.state !== "done") {
              stop(`the restore job did not finish as done (${undo?.state ?? "not queued"})`);
            } else {
              print(`restore job ${undo.id}: done`);
              finalRead = await inner.read("IPV6_GET");
              print("IPV6_GET after the restore (addresses redacted):");
              printJson(finalRead);
              const end = settingsFromRead(ipv6ReadSchema.parse(finalRead)).settings;
              if (JSON.stringify(end) !== JSON.stringify(original)) {
                stop("the read-back after the restore differs from the original");
              } else if (await checkIpv4("after the restore")) {
                print("restored: the final read matches the original");
              }
            }
          }
        } catch (err) {
          stop(`a read-back failed (${redact(err)}); check the Deco by hand`);
        }
      }
      ipv4.points = points;
    } else {
      try {
        ipv4.before = ipv4Of(await inner.read("INTERNET_GET"));
      } catch {
        // diagnostic only
      }
      if (await send(settings, read, "step")) {
        // These must succeed: a fresh login is allowed for them (and only them).
        try {
          const net = await inner.read("INTERNET_GET");
          ipv4.after = ipv4Of(net);
          ipv4.changed = JSON.stringify(ipv4.before) !== JSON.stringify(ipv4.after);
          finalRead = await inner.read("IPV6_GET");
          print("IPV6_GET after the step (addresses redacted):");
          printJson(finalRead);
          const a = ipv4.after as { dial_status?: unknown; inet_status?: unknown };
          print(`IPv4 after the step ${ipv4.changed ? "CHANGED (re-dial?)" : "unchanged"}`);
          if (a.dial_status !== "connected" || a.inet_status !== "online") {
            stop(ipv4Down("after the step", a));
          }
        } catch (err) {
          stop(`the reads after the step failed (${redact(err)}); check the Deco by hand`);
        }
      }
    }
    // The newest step's job is the watched one: Keep or Revert (a cycle that
    // ran clean has kept it already). No answer, or a failed check, reverts. Needs the
    // session open.
    const watchedId = lastJobId as number | null; // set inside send()
    if (watchedId !== null) {
      const d = await keepOrRevert({
        db: deps.db,
        gate,
        jobId: watchedId,
        print,
        ask: deps.ask ?? stdinAsk,
        readInternet: () => inner.read("INTERNET_GET"),
      });
      decisions.push({ jobId: watchedId, state: d.state, reason: d.reason });
      print(`rollback state of job ${watchedId}: ${String(d.state)}`);
      // "REVERTED" is printed only when the revert job is done and the line is up.
      if (d.problem) stop(d.problem);
      else if (d.reverted && d.reason === "check_failed") {
        exitCode = 1;
        print("REVERTED: the connectivity check failed; the pre-change IPv6 state was sent back");
      }
    }
  } finally {
    // Every job this run queued (an undo included) finishes while the session and
    // the database are still open; a change still waiting for Keep or Revert is
    // reverted and writes stop. Only then is a held stop applied.
    await settleRun({ gate: gate, halt: haltIfSent, print });
    // Always let go of the Deco's one admin session.
    await session.close();
    offInterrupt();
    // A stop held back while a revert was pending (it would have refused the revert).
    const halted = haltIfSent.flush();
    if (halted) print(halted);
  }

  // IPv6 addresses (EUI-64 embeds MACs) are redacted before anything is stored.
  const summary = redactor.redact({
    startedAt,
    step,
    to: deps.to ?? null,
    cycle: isCycle(step),
    link: deps.link,
    firmware,
    bodies,
    jobs,
    decisions,
    ipv4,
    finalRead,
  });
  const dir = deps.outDir ?? join("data", "ipv6-change");
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${new Date(startedAt).toISOString().replace(/[:.]/g, "-")}.json`);
  writeFileSync(file, `${JSON.stringify(summary, null, 2)}\n`);
  if (exitCode !== 0) {
    if (originalSettings) {
      print(
        "The change may still be in place (a brief PPPoE re-dial also stops the run before the restore).",
      );
      print("The original settings, to set back by hand in the Deco app:");
      for (const r of settingsSummary(originalSettings)) print(`  ${r.label}: ${r.value}`);
    }
    print(RUNBOOK);
  }
  print(`results: ${file}`);
  print("session released");
  return { exitCode, file, bodies };

  // Nothing was sent: the state does not fit the step.
  function stopWith(why: string): ChangeResult {
    stop(`${why}; nothing sent`);
    return { exitCode: 1, file: null, bodies: [] };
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
    console.log("live:ipv6-change talks to the real Deco: set DECO_MODE=live. Refusing to run.");
    process.exitCode = 2;
    return;
  }
  const db = openDb(env.DATA_DIR, env.MIGRATIONS_DIR, dbFileFor("live"));
  try {
    const { exitCode } = await runIpv6Change({
      env,
      db,
      step: arg("--step"),
      to: arg("--to"),
      dns1: arg("--dns1"),
      dns2: arg("--dns2"),
      yes: args.includes("--yes"),
      confirm: arg("--confirm"),
      dryRun: args.includes("--dry-run"),
      link: arg("--link"),
      allowIpv6On: args.includes("--allow-ipv6-on"),
      allowShapes: args.flatMap((a, i) =>
        a === "--allow-shape" && args[i + 1] ? [args[i + 1]!] : [],
      ),
      outDir: join(env.DATA_DIR, "ipv6-change"),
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
