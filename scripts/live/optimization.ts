// live:optimization -- one Network Optimization scan, or one scan and Optimize, ONE step per run,
// through the panel's own feature service and write gate (docs/protocol/optimization.md). This
// script builds no body of its own.
//
//   vp run live:optimization -- --step scan                        dry run: sends no scan
//   vp run live:optimization -- --step scan --confirm scan --link ethernet
//       NETWORK_OPTIMIZATION_SCAN (0x424F): prints the raw reply and how long it took.
//   vp run live:optimization -- --step optimize                    dry run: sends neither
//   vp run live:optimization -- --step optimize --confirm optimize --link ethernet
//       scans in this run, then sends NETWORK_OPTIMIZATION_OPTIMIZE (0x4250, the app's empty
//       body) only if the scan says need_optimize. Wi-Fi drops for a minute or more, channels
//       change and there is NO undo. The user must be present with the Deco app on a phone.
//
// Safety: both opcodes are `inferred`, so only this script sends them. The main network's band
// switches are compared with docs/capabilities.md before and after (the user may have changed
// them: ask why first). Never resent; a run that ends STOPPED after sending stops writes. One
// login attempt, never retried; the session is released at the end. The scan counts as sent for
// the stop too.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  bandChannels,
  KEPT_CHANNELS,
  keptChannels,
  OPTIMIZE_WORD,
  type BandChannel,
} from "../../src/shared/schemas/optimization.ts";
import { REBOOT_UNPROVEN } from "../../src/shared/schemas/nodes.ts";
import { closeDb, dbFileFor, openDb, type Db } from "../../src/server/db/client.ts";
import { createLivePort, type RouterPort } from "../../src/server/deco/port.ts";
import { EXPECTED_FIRMWARE, getEntry } from "../../src/server/deco/registry.ts";
import {
  DecoSession,
  sessionConfigFromEnv,
  type SessionDeps,
} from "../../src/server/deco/session.ts";
import { loadDotEnv, parseEnv, type Env } from "../../src/server/env.ts";
import {
  optimize,
  runScan,
  scanNotSent,
} from "../../src/server/features/optimization/optimization.ts";
import type { Probe } from "../../src/server/features/connectivity/connectivity.ts";
import { createSystemProbe } from "../../src/server/features/connectivity/probe.ts";
import { createReads } from "../../src/server/features/reads.ts";
import { createGate } from "../../src/server/gate/jobs.ts";
import { createLockout } from "../../src/server/gate/lockout.ts";
import { optimizationStore } from "../../src/server/gate/optimizationStore.ts";
import { policyRepo } from "../../src/server/gate/policy.ts";
import { redact, registerSecrets } from "../../src/server/log.ts";
import { loginLockRepo } from "../../src/server/repos/loginLockRepo.ts";
import { recordedSwitch } from "./lan.ts";
import { liveDbRefusal, panelServerProbe } from "./lib/preflight.ts";
import { writeRecord } from "./lib/records.ts";
import { onInterrupt, settleRun, stopAfterSend } from "./lib/stop.ts";
import { wiredRouteProblem } from "./wifi-verify.ts";
import { LOCK_MESSAGE } from "./snapshot.ts";

export const STEPS = ["scan", "optimize"] as const;
export type Step = (typeof STEPS)[number];

export const RUNBOOK =
  "Optimize has no undo and is never sent again. Check the Deco app: both Decos online, both " +
  "Wi-Fi bands as the user left them. Wait 10 minutes before touching anything; if a Deco stays " +
  "offline, power it off and on. Then clear the stop in the panel.";

export type OptimizationDeps = {
  env: Env;
  // Tests: whether a panel server is running (default: its port on this host answers).
  panelRunning?: () => Promise<boolean>;
  // The LIVE database (dbFileFor("live")); tests pass a temp one.
  db: Db;
  step?: string;
  confirm?: string;
  link?: string;
  // Why the Deco is not reached over a wire, or null. Tests stub it.
  checkLink?: (host: string) => string | null | Promise<string | null>;
  makeSession?: (extra: Pick<SessionDeps, "singleLogin">) => DecoSession;
  outDir?: string;
  capabilitiesFile?: string;
  // Tests: stands in for the panel host's pings of the Decos.
  ping?: Probe["ping"];
  now?: () => number;
  print?: (line: string) => void;
};

export type OptimizationResult = { exitCode: number; file: string | null };

const bandsText = (bands: BandChannel[]) =>
  bands
    .map(
      (b) =>
        `${b.band === "band2_4" ? "2.4 GHz" : "5 GHz"} ${b.enabled === false ? "off" : "on"}, channel ${b.channel ?? "unknown"}`,
    )
    .join("; ");

export async function runOptimization(deps: OptimizationDeps): Promise<OptimizationResult> {
  const print = (line: string) => (deps.print ?? console.log)(redact(line));
  const now = deps.now ?? Date.now;
  const outDir = deps.outDir ?? join("data", "optimization-verify");
  const refuse = (why: string): OptimizationResult => {
    print(`Refusing to run: ${why}`);
    return { exitCode: 2, file: null };
  };

  const step = deps.step as Step | undefined;
  if (!step || !STEPS.includes(step)) return refuse(`pass --step ${STEPS.join("|")}.`);
  if (deps.env.DECO_MODE !== "live") return refuse("set DECO_MODE=live.");
  if (deps.confirm !== undefined && deps.confirm !== step) {
    return refuse(`--confirm must be ${step}.`);
  }
  const dryRun = deps.confirm === undefined;
  if (!dryRun) {
    if (deps.link !== "ethernet") return refuse("pass --link ethernet, on a wired computer.");
    const wired = await (deps.checkLink ?? wiredRouteProblem)(deps.env.DECO_HOST ?? "");
    if (wired) return refuse(wired);
  }
  const stopped = policyRepo.stopped(deps.db);
  if (stopped) return refuse(`writes are stopped (job ${stopped.jobId}: ${stopped.reason}).`);
  if (loginLockRepo.get(deps.db).locked) return refuse("logins are locked; see the runbook.");
  // Another run's jobs are never resumed here, and one writer at a time.
  const busy = await liveDbRefusal(deps.db, deps.panelRunning ?? panelServerProbe(deps.env));
  if (busy) return refuse(busy);

  // Only Optimize can drop the link and need a second login (a rejected one is never retried).
  const extra = { singleLogin: dryRun || step === "scan" };
  const session =
    deps.makeSession?.(extra) ??
    new DecoSession({
      db: deps.db,
      config: sessionConfigFromEnv(deps.env),
      ...extra,
    } satisfies SessionDeps);
  const systemProbe = createSystemProbe();
  const raw = createLivePort(session);
  // The scan was, or may have been, sent: a STOPPED from then on stops writes.
  let scanSent = false;
  // `allowUnverified` for the scan is added here only: the panel's service never passes it.
  const port: RouterPort = {
    write: (name, body, opts) => raw.write(name, body, opts),
    async read(name, opts) {
      if (name !== "NETWORK_OPTIMIZATION_SCAN") return raw.read(name, opts);
      scanSent = true;
      try {
        return await raw.read(name, { ...opts, allowUnverified: true });
      } catch (err) {
        if (scanNotSent(err)) scanSent = false;
        throw err;
      }
    },
  };
  const gate = createGate({
    db: deps.db,
    mode: "live",
    port,
    session,
    lockout: createLockout(),
    ping: deps.ping ?? ((host) => systemProbe.ping(host)),
    enabledAreas: ["optimization"],
    allowUnverified: true,
    holdFullWhenNeverClosed: true,
  });
  const reads = createReads({ port, session: { status: () => session.status() }, now });

  const startedAt = now();
  let exitCode = 0;
  let sent = false;
  const summary: Record<string, unknown> = {};
  const haltIfSent = stopAfterSend(deps.db, now, () => gate.createdIds());
  haltIfSent.alsoWhen(() => scanSent);
  const offInterrupt = onInterrupt({
    db: deps.db,
    gate,
    halt: haltIfSent,
    close: () => session.close(),
    print,
  });
  const stop = (why: string) => {
    exitCode = 1;
    print(`STOPPED: ${why}`);
    // A run that sent anything really stops the gate; a printed line is not a stop.
    const halted = haltIfSent(why);
    if (halted) print(halted);
  };
  const caps = () =>
    readFileSync(
      deps.capabilitiesFile ?? join(import.meta.dirname, "../../docs/capabilities.md"),
      "utf8",
    );
  // The main network's band switches against what docs/capabilities.md last recorded.
  const bandProblem = (bands: BandChannel[]): string | null => {
    const text = caps();
    for (const [band, row] of [
      ["band2_4", "Main network 2.4 GHz"],
      ["band5_1", "Main network 5 GHz"],
    ] as const) {
      const recorded = recordedSwitch(text, row);
      const current = bands.find((b) => b.band === band)?.enabled;
      if (recorded === undefined || current === undefined || current === null) {
        return `${row} cannot be compared with docs/capabilities.md`;
      }
      if (current !== recorded) {
        return `${row} is ${current ? "on" : "off"} but docs/capabilities.md records ${recorded ? "on" : "off"}: ask the user why`;
      }
    }
    return null;
  };
  const readBands = async () => {
    reads.invalidate("WIRELESS_GET");
    return bandChannels((await reads.get("WIRELESS_GET")).value);
  };

  try {
    try {
      // The first read logs in (the one login attempt of this run).
      await reads.get("DEVICE_LIST_GET");
      const { firmware } = session.status();
      summary.firmware = firmware;
      if (firmware !== EXPECTED_FIRMWARE) {
        stop(`the firmware is ${firmware ?? "unknown"}, not the verified one; nothing sent`);
        return { exitCode, file: null };
      }
      const before = await readBands();
      summary.before = before;
      print(`Now: ${bandsText(before)}.`);
      const problem = bandProblem(before);
      if (problem) {
        stop(`${problem}; nothing sent`);
        return { exitCode, file: null };
      }
      if (dryRun) {
        const hex = (n: string) => `0x${getEntry(n)!.opcode.toString(16)}`;
        const wire = `body {"config_version": ${now()}}`;
        print(
          `would send NETWORK_OPTIMIZATION_SCAN (${hex("NETWORK_OPTIMIZATION_SCAN")}), ${wire}`,
        );
        if (step === "optimize") {
          print(
            `then, only if it needs optimizing, NETWORK_OPTIMIZATION_OPTIMIZE (${hex("NETWORK_OPTIMIZATION_OPTIMIZE")}), ${wire}, no undo`,
          );
        }
        print(`dry run: nothing was sent (pass --confirm ${step} to send)`);
        return { exitCode: 0, file: null };
      }

      const sentAt = now();
      const result = await runScan(
        { db: deps.db, port, now },
        {
          onReply: (reply) => {
            summary.scanReply = reply;
            print(`scan reply: ${JSON.stringify(reply)}`);
          },
        },
      );
      summary.scanMs = now() - sentAt;
      print(`the scan took ${String(summary.scanMs)} ms.`);

      if (step === "optimize") {
        // The scan used radio time: nothing is optimized on a band that moved meanwhile.
        const afterScan = bandProblem(await readBands());
        if (afterScan) {
          stop(`${afterScan}; Optimize not sent`);
        } else if (!result.need_optimize) {
          print("the scan found nothing to optimize: Optimize was not sent.");
        } else {
          print(
            `will send NETWORK_OPTIMIZATION_OPTIMIZE (0x4250), body {"config_version": <ms>}. There is no undo.`,
          );
          const started = await optimize(
            {
              db: deps.db,
              reads,
              port,
              gate,
              now,
            },
            OPTIMIZE_WORD,
          );
          if (!started.ok) {
            stop(`refused (${started.reason ?? started.kind}): ${started.error}`);
          } else {
            sent = true;
            const [job] = await started.finished;
            summary.job = job && { id: job.id, state: job.state, error: job.error };
            print(`job ${job?.id}: ${job?.state}${job?.error ? ` - ${job.error}` : ""}`);
            if (job?.state !== "done") stop("the job did not finish as done");
            else if (job.error?.startsWith(REBOOT_UNPROVEN)) {
              stop(`the optimization is unproven (${job.error})`);
            }
            // Waits out the post-write lock (probes no faster than the gap in limits.ts).
            await gate.settled();
          }
        }
      }
      if (sent || step === "scan") {
        const after = await readBands();
        summary.after = after;
        print(`After: ${bandsText(after)}.`);
        const moved = bandProblem(after);
        if (moved) stop(moved);
        if (sent) {
          const stored = optimizationStore.result(deps.db);
          if (stored) {
            summary.result = stored;
            if (stored.changed.length > 0) {
              print(`other Wi-Fi fields changed: ${stored.changed.join(", ")}`);
            }
            if (keptChannels(stored.before, stored.after)) {
              print(`${KEPT_CHANNELS}: do not promote NETWORK_OPTIMIZATION_OPTIMIZE on this run.`);
            }
          }
        }
      }
    } catch (err) {
      if (session.status().state === "login_locked") {
        print(LOCK_MESSAGE);
        stop("the Deco rejected the login");
      } else {
        stop(redact(err));
      }
    }
  } finally {
    // Every job this run queued finishes while the session and the database are still open.
    await settleRun({ gate, halt: haltIfSent, print });
    // Always let go of the Deco's one admin session.
    await session.close();
    offInterrupt();
    const halted = haltIfSent.flush();
    if (halted) print(halted);
    print("session released");
  }

  const file = dryRun ? null : writeRecord(outDir, startedAt, step, summary);
  if (exitCode !== 0 && sent) print(RUNBOOK);
  if (file) print(`results: ${file}`);
  return { exitCode, file };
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
    console.log("live:optimization talks to the real Deco: set DECO_MODE=live. Refusing to run.");
    process.exitCode = 2;
    return;
  }
  const db = openDb(env.DATA_DIR, env.MIGRATIONS_DIR, dbFileFor("live"));
  try {
    const { exitCode } = await runOptimization({
      env,
      db,
      step: arg("--step"),
      confirm: arg("--confirm"),
      link: arg("--link"),
      outDir: join(env.DATA_DIR, "optimization-verify"),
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
