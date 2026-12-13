// live:ipv6-change -- ONE real IPv6 change per run, built by the same code the
// panel's IPv6 screen uses (features/ipv6: settingsFromRead, buildSetBody,
// saveSettings), so a run proves the UI's bodies. Body source:
// docs/protocol/ipv6.md.
//
//   vp run live:ipv6-change --step off --link ethernet --confirm ipv6 [--yes] [--dry-run]
//   vp run live:ipv6-change --step on  ...        (off -> on with the last on-snapshot's settings)
//   vp run live:ipv6-change --step assigned --to <slaac|dhcpv6> ...
//   (a body with a shape that never ran on the M4 is refused unless --allow-shape <name> names it)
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
  VERIFIED_ASSIGNED_TYPES,
  ipv6ReadSchema,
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

export const STEPS = ["off", "on", "assigned"] as const;
export type Step = (typeof STEPS)[number];

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => v !== null && typeof v === "object" && !Array.isArray(v);

export type ChangeDeps = {
  env: Env;
  // The LIVE database (dbFileFor("live")); tests pass a temp one.
  db: Db;
  step?: string;
  to?: string;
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
  let ipv4: { before?: unknown; after?: unknown; changed?: boolean } = {};
  let finalRead: unknown = null;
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
    } else {
      if (!here.settings || !read.enable_ipv6) {
        return stopWith(
          `IPv6 must be on and readable for this step (${here.settings ? "" : here.note})`,
        );
      }
      settings = { ...here.settings, assignedType: deps.to as Ipv6Settings["assignedType"] };
      if (settings.assignedType === here.settings.assignedType) {
        return stopWith("the Assigned Type is already that; not a change");
      }
    }

    const built = buildSetBody(settings, read);
    if (!built.ok) return stopWith(`the settings cannot be turned into a body (${built.why})`);
    bodies = built.bodies;
    // The gate below allows unverified shapes, so this script refuses them itself.
    const weak = [
      ...new Set(built.bodies.flatMap((b) => weakIpv6Shapes((b as { params: unknown }).params))),
    ];
    const notAllowed = weak.filter((x) => !(deps.allowShapes ?? []).includes(x));
    if (notAllowed.length > 0) {
      print(`step ${step}: the body has shapes below m4-verified: ${weak.join(", ")}`);
      return {
        ...refuse(
          `shape(s) ${notAllowed.join(", ")} never ran on the M4; name each with --allow-shape <name> to send them (unverified).`,
        ),
        bodies,
      };
    }
    print(`step ${step}: ${built.bodies.length} request(s), in order (addresses redacted):`);
    for (const b of built.bodies) printJson(b);
    if (deps.dryRun) {
      print("dry run: nothing was written");
      return { exitCode: 0, file: null, bodies };
    }

    print("IPV6_SET is disruptive: expect a possible WAN blip. Before you type the word:");
    print("  - the panel host is on Ethernet; you are at home; no panel server is running");
    print("  - the Deco app is closed during the run, but ready on a phone as the fallback");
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

    try {
      ipv4.before = ipv4Of(await inner.read("INTERNET_GET"));
    } catch {
      // diagnostic only
    }
    // The same call the panel's POST /api/ipv6/settings makes.
    const started = await saveSettings(
      { reads, gate },
      { settings, version: versionOf(read), confirm: deps.confirm! },
    );
    if (!started.ok) {
      stop(`refused (${started.reason ?? started.kind}): ${started.error}`);
      return { exitCode, file: null, bodies };
    }
    if (started.warning) print(`WARNING: ${started.warning}`);
    jobs = (await started.finished).map((j) => ({ id: j.id, state: j.state, error: j.error }));
    for (const j of jobs) print(`job ${j.id}: ${j.state}${j.error ? ` - ${j.error}` : ""}`);
    if (jobs.length !== built.bodies.length || jobs.some((j) => j.state !== "done")) {
      stop("not every request finished as done; writes are stopped");
    } else {
      await gate.settled();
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
  } finally {
    // Always let go of the Deco's one admin session.
    await session.close();
  }

  // IPv6 addresses (EUI-64 embeds MACs) are redacted before anything is stored.
  const summary = redactor.redact({
    startedAt,
    step,
    to: deps.to ?? null,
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
  if (exitCode !== 0) print(RUNBOOK);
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
