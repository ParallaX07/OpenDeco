// live:canary-led -- the project's first live write: flip the LED night-mode
// switch on, measure how the M4 behaves, then put it back.
//
//   vp run live:canary-led --link wifi|ethernet [--yes]   (needs DECO_MODE=live, DECO_HOST,
//                                     DECO_EMAIL, DECO_PASSWORD; close the Deco
//                                     app first; Ethernet preferred, Wi-Fi accepted
//                                     for this cosmetic write)
//
// Body shape: docs/protocol/led.md (deco-local `set_auto_led`): the full 4-key
// AUTO_LED_GET result echoed back with one field changed, no config_version.
//
// Safety: both writes go through the write gate (snapshot, verify, audit). The
// gate here is still built with `allowUnverified` (AUTO_LED_SET is now
// m4-verified, so it is not needed; kept for the scan that confines it to
// scripts/live/). One login, never
// retried (the persisted login lock stays in force). The script refuses to start
// when writes have been stopped, the login is locked or a job is in flight.
//
// Run by hand only, and attended.

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline/promises";
import { pathToFileURL } from "node:url";
import { closeDb, dbFileFor, openDb, type Db } from "../../src/server/db/client.ts";
import { createLivePort, type RouterPort, type WriteBody } from "../../src/server/deco/port.ts";
import {
  DecoSession,
  sessionConfigFromEnv,
  type SessionDeps,
} from "../../src/server/deco/session.ts";
import { AuthRejectedError } from "../../src/server/deco/transport.ts";
import { loadDotEnv, parseEnv, type Env } from "../../src/server/env.ts";
import { createGate, type Gate } from "../../src/server/gate/jobs.ts";
import { createLockout } from "../../src/server/gate/lockout.ts";
import { GateRefusedError, policyRepo } from "../../src/server/gate/policy.ts";
import { limits } from "../../src/server/limits.ts";
import { redact, registerSecrets } from "../../src/server/log.ts";
import { loginLockRepo } from "../../src/server/repos/loginLockRepo.ts";
import { LOCK_MESSAGE } from "./snapshot.ts";
import { claimLiveDb, liveDbRefusal, panelServerProbe } from "./lib/preflight.ts";
import { onInterrupt, settleRun, stopAfterSend } from "./lib/stop.ts";

const KEYS = ["enable", "enable_night_mode", "time_begin", "time_end"] as const;

// docs/safety.md, Recovery runbook, "A setting looks wrong after a write".
export const RUNBOOK =
  "A setting looks wrong after a write: open the audit log in the panel (before/after values), " +
  "or set it back in the Deco app: More -> LED -> turn Night Mode off. Don't retry the canary.";

export type PhaseTiming = {
  job: "flip" | "restore";
  state: string;
  // All relative to the write's acknowledgement.
  readAfterAckMs: number | null;
  readAfterAckSameLink: boolean | null;
  closedAfterMs: number | null;
  reopenedAfterMs: number | null;
  // The port never closed within the hold (the cutoff passed with it open).
  neverClosed: boolean;
  // How long the hold lasted after the ACK. A "never closed" is provisional: it
  // only means the port stayed open for this long.
  heldMs: number | null;
  probes: { atMs: number; up: boolean }[];
};

export type CanarySummary = {
  startedAt: number;
  // How the panel host reaches the Deco; timings are labelled with it.
  link: "wifi" | "ethernet";
  firmware: string | null;
  probeGapMs: number;
  phases: PhaseTiming[];
  stoppedBecause: string | null;
};

export type CanaryDeps = {
  env: Env;
  // Tests: whether a panel server is running (default: its port on this host answers).
  panelRunning?: () => Promise<boolean>;
  // The LIVE database (dbFileFor("live")); tests pass a temp one.
  db: Db;
  makeSession?: () => DecoSession;
  // Skip the typed confirmation (--yes).
  yes?: boolean;
  // Required: how the panel host reaches the Deco (--link wifi|ethernet).
  link?: string;
  // Returns what the user typed at the prompt.
  ask?: (question: string) => Promise<string>;
  outDir?: string;
  now?: () => number;
  print?: (line: string) => void;
};

export type CanaryResult = {
  exitCode: number;
  summary: CanarySummary | null;
  file: string | null;
};

type Led = Record<(typeof KEYS)[number], unknown>;

function validLed(v: unknown): v is { [K in (typeof KEYS)[number]]: boolean | number } {
  if (v === null || typeof v !== "object" || Array.isArray(v)) return false;
  const o = v as Led;
  const keys = Object.keys(o).toSorted();
  return (
    keys.join() === [...KEYS].toSorted().join() &&
    typeof o.enable === "boolean" &&
    typeof o.enable_night_mode === "boolean" &&
    Number.isInteger(o.time_begin) &&
    Number.isInteger(o.time_end)
  );
}

export async function runCanary(deps: CanaryDeps): Promise<CanaryResult> {
  const print = (line: string) => (deps.print ?? console.log)(redact(line));
  const now = deps.now ?? Date.now;
  const refuse = (why: string): CanaryResult => {
    print(`Refusing to run: ${why}`);
    return { exitCode: 2, summary: null, file: null };
  };

  if (deps.env.DECO_MODE !== "live") return refuse("set DECO_MODE=live.");
  if (deps.link !== "wifi" && deps.link !== "ethernet") {
    return refuse("pass --link wifi or --link ethernet (how this host reaches the Deco).");
  }
  const link = deps.link;
  const stopped = policyRepo.stopped(deps.db);
  if (stopped) return refuse(`writes are stopped (job ${stopped.jobId}: ${stopped.reason}).`);
  if (loginLockRepo.get(deps.db).locked) return refuse("logins are locked; see the runbook.");
  // Another run's jobs are never resumed here, and one writer at a time.
  const busy = await liveDbRefusal(deps.db, deps.panelRunning ?? panelServerProbe(deps.env));
  if (busy) return refuse(busy);

  print("live:canary-led will, on the real Deco:");
  print("  1. log in once and read AUTO_LED_GET (the LED / night-mode setting)");
  print("  2. write it back with Night Mode ON (nothing else changes), read back, verify");
  print("  3. watch the control port close and reopen (connect-only probes, 5 s apart)");
  print("  4. write the original value back (Night Mode off), read back, verify");
  print("Before you type yes:");
  print("  - the panel host is on a stable link to the main Deco: Ethernet preferred;");
  print("    Wi-Fi is accepted for this cosmetic LED write, with Wi-Fi power-saving off");
  print("    and no VPN routing LAN traffic");
  print("  - the Deco app is closed during the run, but ready on a phone as the fallback");
  print("  - no panel server and no live `vp dev` is running");
  print(`  - link recorded for the timings: ${deps.link}`);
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
    if ((await ask('Type "yes" to continue: ')).trim() !== "yes") return refuse("not confirmed.");
  }

  // Not singleLogin: the gate's connect-only probe path may log in again after
  // the port reopens. The persisted login lock still stops everything after
  // one rejected login.
  const session =
    deps.makeSession?.() ??
    new DecoSession({ db: deps.db, config: sessionConfigFromEnv(deps.env) } satisfies SessionDeps);
  const inner = createLivePort(session);

  // Timestamps for the phase in progress, relative to the write's ACK.
  let ackAt: number | null = null;
  let phase: PhaseTiming | null = null;
  const rel = () => now() - ackAt!;
  const port: RouterPort = {
    async read(name, opts) {
      const value = await inner.read(name, opts);
      if (phase && ackAt !== null && phase.readAfterAckMs === null) {
        phase.readAfterAckMs = rel();
        phase.readAfterAckSameLink = Boolean(opts?.existingLinkOnly);
      }
      return value;
    },
    async write(name, body, opts) {
      try {
        return await inner.write(name, body, opts);
      } finally {
        // Also when the reply was lost to a closing link: the time is still the
        // best "write acknowledged" mark we have.
        ackAt = now();
      }
    },
  };
  const watched = {
    status: () => session.status(),
    async probeReachable() {
      const up = await session.probeReachable();
      if (phase && ackAt !== null) {
        phase.probes.push({ atMs: rel(), up });
        if (!up && phase.closedAfterMs === null) phase.closedAfterMs = rel();
        else if (up && phase.closedAfterMs !== null && phase.reopenedAfterMs === null) {
          phase.reopenedAfterMs = rel();
        }
      }
      return up;
    },
  };
  const gate: Gate = createGate({
    db: deps.db,
    mode: "live",
    port,
    session: watched,
    lockout: createLockout(),
    enabledAreas: ["led"],
    allowUnverified: true,
    // Job 2 must not race a late close: a port that never closes is held the
    // whole window, not just to the 25 s cutoff.
    holdFullWhenNeverClosed: true,
  });

  const summary: CanarySummary = {
    startedAt: now(),
    link,
    firmware: null,
    probeGapMs: limits.lockedPortProbeGapMs,
    phases: [],
    stoppedBecause: null,
  };
  let exitCode = 0;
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
    summary.stoppedBecause = why;
    exitCode = 1;
    print(`STOPPED: ${why}`);
    // A run that queued a write really stops the gate; a printed line is not a stop.
    const halted = haltIfSent(why);
    if (halted) print(halted);
  };

  // One phase: submit, wait for the job, then for the port to settle.
  async function phaseJob(name: PhaseTiming["job"], body: WriteBody, disruptive: boolean) {
    ackAt = null;
    phase = {
      job: name,
      state: "queued",
      readAfterAckMs: null,
      readAfterAckSameLink: null,
      closedAfterMs: null,
      reopenedAfterMs: null,
      neverClosed: false,
      heldMs: null,
      probes: [],
    };
    summary.phases.push(phase);
    let finished;
    try {
      ({ finished } = gate.submit({
        area: "led",
        write: "AUTO_LED_SET",
        read: "AUTO_LED_GET",
        body,
        // All four keys: expected is the full params.
        paths: [...KEYS],
        disruptive,
        // The snapshot echo: on a mismatch the gate puts back what it read first.
        restore: (snapshot) => ({ operation: "set", params: snapshot as Record<string, unknown> }),
        // The restore job must never fail quietly: any failure stops writes.
        stopOnFailure: name === "restore",
      }));
    } catch (err) {
      if (!(err instanceof GateRefusedError)) throw err;
      stop(`the gate refused the ${name} job: ${err.message}`);
      return false;
    }
    const job = await finished;
    phase.state = job.state;
    print(`job ${job.id} (${name}): ${job.state}${job.error ? ` - ${job.error}` : ""}`);
    if (job.state !== "done") return false;
    // Hold: the gate probes the port (never faster than the gap) until it has
    // closed and reopened, or the never-closed cutoff / window passes.
    await gate.settled();
    phase.heldMs = rel();
    const closed = phase.closedAfterMs !== null;
    phase.neverClosed = !closed;
    if (closed && phase.reopenedAfterMs === null) {
      stop(`the control port closed and did not reopen within ${limits.postWriteLockoutMs} ms`);
      return false;
    }
    print(
      `  read after ACK: ${phase.readAfterAckMs ?? "none"} ms ` +
        `(${phase.readAfterAckSameLink ? "same link" : "after reconnect"}); ` +
        `port closed: ${closed ? `${phase.closedAfterMs} ms` : `never (within ${phase.heldMs} ms, provisional)`}; ` +
        `reopened: ${phase.reopenedAfterMs ?? "n/a"} ms`,
    );
    return true;
  }

  try {
    let original: unknown;
    try {
      original = await inner.read("AUTO_LED_GET");
    } catch (err) {
      if (err instanceof AuthRejectedError) {
        print(LOCK_MESSAGE);
        stop("the Deco rejected the login");
      } else stop(`could not read AUTO_LED_GET: ${redact(err)}`);
      return { exitCode, summary, file: null };
    }
    summary.firmware = session.status().firmware;
    if (!validLed(original)) {
      stop("AUTO_LED_GET does not have exactly enable, enable_night_mode, time_begin, time_end");
      return { exitCode, summary, file: null };
    }
    if (original.enable_night_mode) {
      stop("Night Mode is already on: the canary would turn it off. Not inverting; nothing sent.");
      return { exitCode, summary, file: null };
    }
    print(`read: ${JSON.stringify(original)}`);

    const flip: WriteBody = {
      operation: "set",
      params: { ...original, enable_night_mode: true },
    };
    const back: WriteBody = { operation: "set", params: { ...original } };

    const flipped = await phaseJob("flip", flip, false);
    if (!flipped) {
      if (!summary.stoppedBecause) stop("the flip job did not finish as done");
    } else if (policyRepo.stopped(deps.db)) {
      stop("writes were stopped by the gate");
    } else {
      // Only after the port has reopened (phaseJob waited for it).
      const restored = await phaseJob("restore", back, true);
      if (!restored && !summary.stoppedBecause) stop("the restore job did not finish as done");
      else if (restored && policyRepo.stopped(deps.db)) stop("writes were stopped by the gate");
    }
  } finally {
    // Every job this run queued (an undo included) finishes while the session and
    // the database are still open; a change still waiting for Keep or Revert is
    // reverted and writes stop. Only then is a held stop applied.
    await settleRun({ gate: gate, halt: haltIfSent, print });
    // Always let go of the Deco's one admin session.
    await session.close();
    offInterrupt();
    // A stop held back while a job of this run was moving (it would have refused it).
    const halted = haltIfSent.flush();
    if (halted) print(halted);
  }

  let file: string | null = null;
  const dir = deps.outDir ?? join("data", "canary-led");
  mkdirSync(dir, { recursive: true });
  file = join(dir, `${new Date(summary.startedAt).toISOString().replace(/[:.]/g, "-")}.json`);
  writeFileSync(file, `${JSON.stringify(summary, null, 2)}\n`);

  if (exitCode !== 0) {
    print(RUNBOOK);
  } else {
    const secs = (ms: number | null) => (ms === null ? "n/a" : `${(ms / 1000).toFixed(1)} s`);
    print("");
    print("Paste into docs/capabilities.md (post-write lockout row):");
    for (const p of summary.phases) {
      print(
        `- [${link}] AUTO_LED_SET ${p.job}: read after ACK ${secs(p.readAfterAckMs)} ` +
          `(${p.readAfterAckSameLink ? "same link" : "after reconnect"}); control port ` +
          `${p.neverClosed ? `never closed within ${secs(p.heldMs)} (provisional)` : `closed after ${secs(p.closedAfterMs)}, reopened after ${secs(p.reopenedAfterMs)}`}` +
          ` (probes every ${secs(limits.lockedPortProbeGapMs)}); firmware ${summary.firmware ?? "unknown"}`,
      );
    }
  }
  print(`timings: ${file}`);
  print("session released");
  return { exitCode, summary, file };
}

async function main(): Promise<void> {
  loadDotEnv();
  const env = parseEnv();
  registerSecrets(env);
  if (env.DECO_MODE !== "live") {
    console.log("live:canary-led talks to the real Deco: set DECO_MODE=live. Refusing to run.");
    process.exitCode = 2;
    return;
  }
  claimLiveDb(env);
  const db = openDb(env.DATA_DIR, env.MIGRATIONS_DIR, dbFileFor("live"));
  try {
    const { exitCode } = await runCanary({
      env,
      db,
      yes: process.argv.includes("--yes"),
      link: process.argv[process.argv.indexOf("--link") + 1],
      outDir: join(env.DATA_DIR, "canary-led"),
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
