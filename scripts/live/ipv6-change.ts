// live:ipv6-change -- ONE real IPv6 change per run, built by the same code the
// panel's IPv6 screen uses (features/ipv6: settingsFromRead, buildSetBody,
// saveSettings), so a run proves the UI's bodies. Body source:
// docs/protocol/ipv6.md.
//
//   vp run live:ipv6-change --step off --link ethernet --confirm ipv6 [--yes] [--dry-run]
//   vp run live:ipv6-change --step on  ...        (off -> on with the last on-snapshot's settings)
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
//                          (SQLite snapshots; no such snapshot = refused). Two jobs:
//                          {enable_ipv6, wan} then the full body (fw 1.8.2 order)
//   assigned  on  -> on    only lan.assigned_type changes. Two jobs.
//   pd-off, dns-manual, get-addr, assigned-other   (on -> on) ONE run is a whole cycle:
//             1. read IPV6_GET (the original) and INTERNET_GET (IPv4 must be connected + online)
//             2. write the change (the same saveSettings the panel calls), read back, check IPv4
//             3. write the original back, built from the read of step 1, read back, check IPv4
//             4. the final read must map to exactly the original settings
//             Any anomaly (a failed job, a read-back that differs, IPv4 not connected and
//             online, a read that fails) ends the run as STOPPED at once: no retry, no
//             second restore attempt. The runbook then says how to set it back by hand.
//             The bodies are docs/protocol/ipv6.md's app-derived ones (none ran on hardware
//             before), so each needs --allow-shape (the dry run says which).
//
// Safety: IPV6_SET is disruptive and guarded. It goes through the write gate
// (snapshot, typed confirmation word, expectedBefore, send, verify the keys
// sent, audit). A failed verify stops all writes (no automatic restore). One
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
  saveSettings,
  versionOf,
  settingsFromRead,
} from "../../src/server/features/ipv6/ipv6.ts";
import { createReads, ReadsUnavailableError } from "../../src/server/features/reads.ts";
import { createGate } from "../../src/server/gate/jobs.ts";
import { createLockout } from "../../src/server/gate/lockout.ts";
import { policyRepo } from "../../src/server/gate/policy.ts";
import { redact, registerSecrets } from "../../src/server/log.ts";
import { loginLockRepo } from "../../src/server/repos/loginLockRepo.ts";
import { snapshotsRepo } from "../../src/server/repos/snapshotsRepo.ts";
import { IN_FLIGHT, writeJobsRepo } from "../../src/server/repos/writeJobsRepo.ts";
import { Redactor } from "../fixtures/redact.ts";
import { RUNBOOK } from "./ipv6-writeback.ts";
import { LOCK_MESSAGE } from "./snapshot.ts";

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
  ask?: (question: string) => Promise<string>;
  outDir?: string;
  now?: () => number;
  print?: (line: string) => void;
};

export type ChangeResult = { exitCode: number; file: string | null; bodies: unknown[] };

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
  if (!deps.dryRun && !deps.confirm) {
    return refuse("pass --confirm <word> (the registry word of IPV6_SET); there is no default.");
  }
  if (!deps.dryRun && deps.link !== "ethernet") {
    return refuse("pass --link ethernet: this guarded write is never run over Wi-Fi.");
  }
  const stopped = policyRepo.stopped(deps.db);
  if (stopped) return refuse(`writes are stopped (job ${stopped.jobId}: ${stopped.reason}).`);
  if (loginLockRepo.get(deps.db).locked) return refuse("logins are locked; see the runbook.");
  if (writeJobsRepo.listByStates(deps.db, IN_FLIGHT).length > 0) {
    return refuse("a write job is still in flight in the live database.");
  }

  const session =
    deps.makeSession?.() ??
    new DecoSession({ db: deps.db, config: sessionConfigFromEnv(deps.env) } satisfies SessionDeps);
  const inner = createLivePort(session);
  const reads = createReads({ port: inner, session: { status: () => session.status() }, now });
  const gate = createGate({
    db: deps.db,
    mode: "live",
    port: inner,
    session,
    lockout: createLockout(),
    enabledAreas: ["ipv6"],
    allowUnverified: true,
    holdFullWhenNeverClosed: true,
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
  // A cycle's original settings, for the manual restore note.
  let originalSettings: Ipv6Settings | null = null;
  const stop = (why: string) => {
    exitCode = 1;
    print(`STOPPED: ${why}`);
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
    // The gate below allows unverified shapes, so this script refuses them itself.
    const weak = [
      ...new Set(
        [...built.bodies, ...restoreBodies].flatMap((b) =>
          weakIpv6Shapes((b as { params: unknown }).params),
        ),
      ),
    ];
    const notAllowed = weak.filter((x) => !(deps.allowShapes ?? []).includes(x));
    if (notAllowed.length > 0) {
      print(`step ${step}: the bodies have shapes below m4-verified: ${weak.join(", ")}`);
      return {
        ...refuse(
          `shape(s) ${notAllowed.join(", ")} never ran on the M4; name each with --allow-shape <name> to send them (unverified).`,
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
    if (!deps.yes) {
      const ask =
        deps.ask ??
        (async (q) => {
          const rl = createInterface({ input: process.stdin, output: process.stdout });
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
          stop(`IPv4 is not connected and online ${label} (${JSON.stringify(v)})`);
          return false;
        }
        return true;
      } catch (err) {
        stop(`INTERNET_GET failed ${label} (${redact(err)}); check the Deco by hand`);
        return false;
      }
    };
    // The same call the panel's POST /api/ipv6/settings makes.
    const send = async (target: Ipv6Settings, base: unknown, count: number, label: string) => {
      const started = await saveSettings(
        { reads, gate },
        { settings: target, version: versionOf(base), confirm: deps.confirm! },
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
      if (done.length !== count || done.some((j) => j.state !== "done")) {
        stop(`not every ${label} request finished as done; writes are stopped`);
        return false;
      }
      // The polite wait: the post-write lockout, before anything else is read.
      await gate.settled();
      return true;
    };

    if (original) {
      // A cycle starts only from a healthy IPv4 line.
      if (!(await checkIpv4("before the change"))) {
        return { exitCode, file: null, bodies };
      }
      if (!(await send(settings, read, built.bodies.length, "change"))) {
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
            if (await send(original, afterChange, restoreBodies.length, "restore")) {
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
      if (await send(settings, read, built.bodies.length, "step")) {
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
            stop(`IPv4 is not connected and online after the step (${JSON.stringify(a)})`);
          }
        } catch (err) {
          stop(`the reads after the step failed (${redact(err)}); check the Deco by hand`);
        }
      }
    }
  } finally {
    // Always let go of the Deco's one admin session.
    await session.close();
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
