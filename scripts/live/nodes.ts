// live:nodes -- the Location round trip, the disabled Reboot Schedule write-back and one reboot of
// the satellite Deco, ONE step per run, built by the same feature services the panel's routes call
// (features/nodes/nodes.ts). This script builds no body of its own. Body sources:
// docs/protocol/nodes.md.
//
//   vp run live:nodes -- --step <step>            dry run: logs in once, only reads, prints the body
//   vp run live:nodes -- --step <step> --yes      sends that one body
//
//     --step location-writeback  NICKNAME_SET with the satellite's current location (no change)
//     --step location-change     the satellite's location master_bedroom -> office
//     --step location-restore    the location before the last location-change (data/nodes-verify/)
//     --step schedule-writeback  REBOOT_SCHEDULE_SET echoing the read, only while the schedule is
//                                off (guarded: needs --confirm reboot)
//   vp run live:nodes -- --reboot-satellite [--yes --confirm reboot]
//                                DEVICE_LIST_REBOOT with the satellite's id only (guarded). The
//                                main Deco and the whole network are never rebooted here.
//
// The guarded writes stay refused until the guarded tier in src/server/gate/policy.ts lists them.
// Safety: every write goes through the write gate (snapshot, send, read back or watch, audit). A
// change refuses when the Deco differs from the value docs/capabilities.md last recorded: the
// user may have changed it, so ask why first. One login attempt, never retried; a run that ends
// STOPPED after a send stops writes; the session is released at the end.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  CUSTOM_LOCATION,
  LOCATION_PRESETS,
  REBOOT_CONFIRM,
  REBOOT_UNPROVEN,
  locationRequestSchema,
  minutesToTime,
  type ScheduleFields,
} from "../../src/shared/schemas/nodes.ts";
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
import { decodeText } from "../../src/server/features/decode.ts";
import type { Started } from "../../src/server/features/ipv6/ipv6.ts";
import {
  loadNodes,
  loadSchedule,
  rebootNodes,
  saveLocation,
  saveSchedule,
  type Deps,
} from "../../src/server/features/nodes/nodes.ts";
import { createReads, ReadsUnavailableError } from "../../src/server/features/reads.ts";
import { createGate, type Gate } from "../../src/server/gate/jobs.ts";
import { createLockout } from "../../src/server/gate/lockout.ts";
import { GateRefusedError, policyRepo } from "../../src/server/gate/policy.ts";
import { redact, registerSecrets } from "../../src/server/log.ts";
import { loginLockRepo } from "../../src/server/repos/loginLockRepo.ts";
import { LOCK_MESSAGE } from "./snapshot.ts";
import { liveDbRefusal, panelServerProbe } from "./lib/preflight.ts";
import { jobDone, openRecord, readRecords, writeRecord, type Rec } from "./lib/records.ts";
import { onInterrupt, settleRun, stopAfterSend } from "./lib/stop.ts";

export const STEPS = [
  "location-writeback",
  "location-change",
  "location-restore",
  "schedule-writeback",
  "reboot-satellite",
] as const;
export type Step = (typeof STEPS)[number];

export const CHANGE_TO = "office";

export const RUNBOOK =
  "A write did not finish cleanly, so the panel stops writes. Check the Deco app: both Decos " +
  "online, the satellite's Location and More -> System -> Reboot Schedule. Put back what differs " +
  "by hand, then clear the stop in the panel. Don't retry the write.";

// Device facts rows in docs/capabilities.md: what the user last chose.
export function recordedLocation(capabilities: string): string | undefined {
  return /^\|\s*Satellite location\b[^|]*\|\s*([a-z_]+)\b/im.exec(capabilities)?.[1];
}
export function recordedSchedule(capabilities: string): string | undefined {
  return /^\|\s*Reboot Schedule state\b[^|]*\|\s*((?:on|off), every_(?:day|week), \d\d:\d\d)\b/im.exec(
    capabilities,
  )?.[1];
}
const scheduleText = (s: ScheduleFields) =>
  `${s.enabled ? "on" : "off"}, ${s.mode}, ${minutesToTime(s.time)}`;

export type NodesDeps = {
  env: Env;
  // Tests: whether a panel server is running (default: its port on this host answers).
  panelRunning?: () => Promise<boolean>;
  // The LIVE database (dbFileFor("live")); tests pass a temp one.
  db: Db;
  step?: string;
  yes?: boolean;
  confirm?: string;
  makeSession?: (extra: Pick<SessionDeps, "singleLogin">) => DecoSession;
  // Tests only: what stands in for the gate's guarded tier.
  enabledGuarded?: ReadonlySet<number>;
  outDir?: string;
  capabilitiesFile?: string;
  now?: () => number;
  print?: (line: string) => void;
};

export type NodesResult = { exitCode: number; file: string | null; bodies: unknown[] };

const DRY_RUN = Symbol("dry-run");
const GUARDED_WRITE: Partial<Record<Step, string>> = {
  "schedule-writeback": "REBOOT_SCHEDULE_SET",
  "reboot-satellite": "DEVICE_LIST_REBOOT",
};

export async function runNodes(deps: NodesDeps): Promise<NodesResult> {
  const print = (line: string) => (deps.print ?? console.log)(redact(line));
  const now = deps.now ?? Date.now;
  const outDir = deps.outDir ?? join("data", "nodes-verify");
  const refuse = (why: string): NodesResult => {
    print(`Refusing to run: ${why}`);
    return { exitCode: 2, file: null, bodies: [] };
  };

  const step = deps.step as Step | undefined;
  if (!step || !STEPS.includes(step)) {
    return refuse(`pass --step ${STEPS.slice(0, -1).join("|")}, or --reboot-satellite.`);
  }
  if (deps.env.DECO_MODE !== "live") return refuse("set DECO_MODE=live.");
  const dryRun = !deps.yes;
  const guarded = GUARDED_WRITE[step];
  if (guarded && !dryRun) {
    if (deps.confirm !== REBOOT_CONFIRM)
      return refuse(`${step} needs --confirm ${REBOOT_CONFIRM}.`);
    if (!(deps.enabledGuarded ?? ENABLED_GUARDED).has(getEntry(guarded)!.opcode)) {
      return refuse(`${guarded} is in the guarded tier and not enabled.`);
    }
  }
  const stopped = policyRepo.stopped(deps.db);
  if (stopped) return refuse(`writes are stopped (job ${stopped.jobId}: ${stopped.reason}).`);
  if (loginLockRepo.get(deps.db).locked) return refuse("logins are locked; see the runbook.");

  const recs = readRecords(outDir);
  const changed = openRecord(recs, "location-change", "location-restore", jobDone);
  if (step === "location-change" && changed) {
    return refuse("an earlier location-change is not restored yet: run --step location-restore.");
  }
  if (step === "location-restore" && !changed) {
    return refuse(`no finished location-change record in ${outDir} that is still open.`);
  }
  // Another run's jobs are never resumed here, and one writer at a time.
  const busy = await liveDbRefusal(deps.db, deps.panelRunning ?? panelServerProbe(deps.env));
  if (busy) return refuse(busy);

  // A dry run only reads, so it never logs in twice. A real step may: the Deco can drop the
  // link after a write, and the read-back then needs it again.
  const extra = { singleLogin: dryRun };
  if (!dryRun) {
    print("A dropped link may be reconnected after the write; a rejected login is never retried.");
  }
  const session =
    deps.makeSession?.(extra) ??
    new DecoSession({
      db: deps.db,
      config: sessionConfigFromEnv(deps.env),
      enabledGuarded: deps.enabledGuarded,
      ...extra,
    } satisfies SessionDeps);
  const inner = createLivePort(session, deps.enabledGuarded);
  const realGate: Gate = createGate({
    db: deps.db,
    mode: "live",
    port: inner,
    session,
    lockout: createLockout(),
    enabledAreas: ["nodes", "reboot", "reboot-schedule"],
    enabledGuarded: deps.enabledGuarded,
    allowUnverified: true,
    holdFullWhenNeverClosed: true,
  });

  const sentBodies: unknown[] = [];
  const will: unknown[] = [];
  let sentWrite: string | null = null;
  // Shows the exact body, then (unless this is a dry run) submits it.
  const gate: Deps["gate"] = {
    preflight: (area) => realGate.preflight(area),
    submit(spec) {
      const opcode = getEntry(spec.write)?.opcode;
      print(`will send ${spec.write}${opcode ? ` (0x${opcode.toString(16)})` : ""}:`);
      print(JSON.stringify(spec.body));
      will.push(spec.body);
      if (dryRun) throw DRY_RUN;
      sentBodies.push(spec.body);
      sentWrite = spec.write;
      return realGate.submit(spec);
    },
  };
  const reads = createReads({ port: inner, session: { status: () => session.status() }, now });
  const svc: Deps = { reads, gate };

  const startedAt = now();
  let exitCode = 0;
  let firmware: string | null = null;
  let job: { id: number; state: string; error: string | null } | null = null;
  const summary: Rec = {};
  const haltIfSent = stopAfterSend(deps.db, now, () => realGate.createdIds());
  // Ctrl-C or kill: persist the stop, let go of the session.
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
  const nothingSent = (why: string): NodesResult => {
    stop(`${why}; nothing sent`);
    return { exitCode, file: null, bodies: [] };
  };
  const caps = () =>
    readFileSync(
      deps.capabilitiesFile ?? join(import.meta.dirname, "../../docs/capabilities.md"),
      "utf8",
    );
  const theSatellite = async () => {
    reads.invalidate("DEVICE_LIST_GET");
    const view = await loadNodes(reads);
    const sats = view.nodes.filter((n) => n.role === "satellite");
    return sats.length === 1 ? sats[0] : undefined;
  };
  // The raw custom name, for a location of "custom".
  const customName = async (id: string) => {
    const value = (await reads.get("DEVICE_LIST_GET")).value as {
      device_list: { device_id?: string; custom_nickname?: string }[];
    };
    return decodeText(value.device_list.find((n) => n.device_id === id)?.custom_nickname);
  };

  try {
    let started: Started;
    // After the write: what to read and compare. Set per step.
    let afterCheck: () => Promise<string | null>;
    try {
      // The first read logs in (the one login attempt of this run).
      await reads.get("DEVICE_LIST_GET");
      firmware = session.status().firmware;
      if (firmware !== EXPECTED_FIRMWARE) {
        return nothingSent(
          `the Deco's firmware is ${firmware ?? "unknown"}, not the verified ${EXPECTED_FIRMWARE}`,
        );
      }

      if (step === "schedule-writeback") {
        const view = await loadSchedule(reads);
        const current: ScheduleFields = {
          enabled: view.enabled,
          mode: view.mode,
          day: view.day,
          time: view.time,
        };
        const text = scheduleText(current);
        const recorded = recordedSchedule(caps());
        print(`Reboot Schedule is ${text} now; docs/capabilities.md last recorded ${recorded}.`);
        if (recorded !== text) {
          return nothingSent(
            "the Reboot Schedule differs from the recorded one (or there is no row): ask the user why before writing",
          );
        }
        if (current.enabled) {
          return nothingSent(
            "the Reboot Schedule is on: this step only writes back a disabled one",
          );
        }
        summary.before = text;
        started = await saveSchedule(
          svc,
          { settings: current, confirm: REBOOT_CONFIRM },
          { writeBack: true },
        );
        afterCheck = async () => {
          reads.invalidate("REBOOT_SCHEDULE_GET");
          const after = scheduleText(await loadSchedule(reads));
          summary.after = after;
          print(`Reboot Schedule reads ${after} after the step.`);
          return after === text ? null : `Reboot Schedule reads ${after}, not ${text}`;
        };
      } else {
        const sat = await theSatellite();
        if (!sat?.online) {
          return nothingSent("there is not exactly one satellite Deco, online");
        }
        if (step === "reboot-satellite") {
          started = await rebootNodes(svc, { ids: [sat.id], confirm: REBOOT_CONFIRM });
          afterCheck = async () => {
            const after = await theSatellite();
            summary.after = after?.online ? "online" : "offline";
            print(`the satellite reads ${String(summary.after)} after the step.`);
            return after?.online ? null : "the satellite is not online";
          };
        } else {
          const before = sat.location;
          const name = before === CUSTOM_LOCATION ? await customName(sat.id) : "";
          let target = before;
          let targetName = name;
          print(`The satellite's location is ${before} now.`);
          if (step === "location-change") {
            const recorded = recordedLocation(caps());
            print(`docs/capabilities.md last recorded it as ${recorded}.`);
            if (recorded !== before) {
              return nothingSent(
                "the location differs from the recorded one (or there is no row): ask the user why before changing it",
              );
            }
            if (before === CHANGE_TO) return nothingSent(`the location is already ${CHANGE_TO}`);
            target = CHANGE_TO;
          } else if (step === "location-restore") {
            if (before !== changed!.set) {
              return nothingSent(
                `the location is ${before} but the change set ${String(changed!.set)}: ask the user why before putting it back`,
              );
            }
            target = String(changed!.before);
            targetName = typeof changed!.beforeName === "string" ? changed!.beforeName : "";
          }
          const request = locationRequestSchema.safeParse({
            id: sat.id,
            location: target,
            name: targetName,
          });
          if (!request.success) {
            return nothingSent(
              `the location ${target} is not one the panel can send (${LOCATION_PRESETS.join(", ")} or a custom name)`,
            );
          }
          summary.before = before;
          summary.beforeName = name;
          summary.set = target;
          started = await saveLocation(svc, request.data, {
            writeBack: step === "location-writeback",
          });
          afterCheck = async () => {
            const after = (await theSatellite())?.location;
            summary.after = after;
            print(`the satellite's location reads ${after} after the step.`);
            return after === target ? null : `the location reads ${after}, not ${target}`;
          };
        }
      }
    } catch (err) {
      if (err === DRY_RUN) {
        print("dry run: nothing was written (pass --yes to send)");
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
    const [done] = await started.finished;
    job = done ? { id: done.id, state: done.state, error: done.error } : null;
    print(`job ${job?.id}: ${job?.state}${job?.error ? ` - ${job.error}` : ""}`);
    if (job?.state !== "done") stop("the job did not finish as done");
    else if (job.error?.startsWith(REBOOT_UNPROVEN)) {
      stop(`the reboot is unproven (${job.error}): do not promote DEVICE_LIST_REBOOT on this run`);
    }
    // Waits out the post-write lock (probes no faster than the gap in limits.ts).
    await realGate.settled();
    if (policyRepo.stopped(deps.db) && job?.state === "done" && exitCode === 0) {
      stop("writes were stopped by the gate");
    }
    try {
      const problem = await afterCheck();
      if (problem && job?.state === "done") stop(problem);
    } catch (err) {
      // After a satellite reboot this is a failure too: the job had seen it come back.
      stop(`the read after the step failed (${redact(err)}); check the Deco by hand`);
    }
  } finally {
    // Every job this run queued finishes while the session and the database are still open.
    await settleRun({ gate: realGate, halt: haltIfSent, print });
    // Always let go of the Deco's one admin session.
    await session.close();
    offInterrupt();
    const halted = haltIfSent.flush();
    if (halted) print(halted);
  }

  const file = writeRecord(outDir, startedAt, step, {
    firmware,
    write: sentWrite,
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
    console.log("live:nodes talks to the real Deco: set DECO_MODE=live. Refusing to run.");
    process.exitCode = 2;
    return;
  }
  const reboot = args.includes("--reboot-satellite");
  const step = arg("--step");
  if (step === "reboot-satellite" || (reboot && step !== undefined)) {
    console.log("Refusing to run: a reboot is --reboot-satellite alone, never a --step.");
    process.exitCode = 2;
    return;
  }
  const db = openDb(env.DATA_DIR, env.MIGRATIONS_DIR, dbFileFor("live"));
  try {
    const { exitCode } = await runNodes({
      env,
      db,
      step: reboot ? "reboot-satellite" : step,
      yes: args.includes("--yes") && !args.includes("--dry-run"),
      confirm: arg("--confirm"),
      outDir: join(env.DATA_DIR, "nodes-verify"),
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
