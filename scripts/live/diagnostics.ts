// live:diagnostics -- READ-ONLY run for the Network Diagnostics Test Gate: someone pulls
// the Deco's WAN cable (or the modem's line) while this watches. It sends no write opcode:
// every router read goes through a port that refuses anything but a registry read.
//
//   vp run live:diagnostics [-- --max-minutes 20]
//   (needs DECO_MODE=live, DECO_HOST, DECO_EMAIL, DECO_PASSWORD; close the Deco app first;
//    stop the panel server: it would share the Deco's one admin session)
//
// Drive it with an answers file, like the Keep answers of the other live scripts:
//   touch /tmp/diag-answers; tail -f /tmp/diag-answers | vp run live:diagnostics
//   echo diag >> /tmp/diag-answers    run the full diagnostics now (after pulling the cable)
//   echo ready >> /tmp/diag-answers   first, after the printed checklist (nothing is sent before)
//   echo done >> /tmp/diag-answers    stop (after plugging the cable back in)
// (plain stdin works too: type diag or done.) Ctrl-C also stops and still writes the record.
//
// Phases: 1 baseline (one diagnostics run, verdict printed). 2 watch (every
// max(diagHistoryIntervalMs, fastPollMs): INTERNET_GET and DEVICE_LIST_GET through the read
// layer, then one Connection History round into the live DB's diag_samples; one line each).
// 3 record: data/diag-verify/<iso>.json, redacted, with every sample, the raw router status
// values seen, the transitions (redacted raw bodies, future fixtures) and every verdict.
//
// Safety: one login, never retried (a rejected login sets the persisted lock and exits);
// no write opcode; the session is released in `finally`, also on SIGINT. If the session goes
// unusable the run stops or goes host-only (the read layer backs off: no new login, no
// read faster than the poll limits).
//
// Run by hand only, and attended.

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { pathToFileURL } from "node:url";
import { z } from "zod";
import { deviceListResultSchema } from "../../src/shared/schemas/deviceList.ts";
import type { DiagnosticsResult } from "../../src/shared/schemas/diagnostics.ts";
import { internetResultSchema } from "../../src/shared/schemas/routerReads.ts";
import { closeDb, dbFileFor, openDb, type Db } from "../../src/server/db/client.ts";
import { createLivePort, type RouterPort } from "../../src/server/deco/port.ts";
import { REGISTRY, getEntry } from "../../src/server/deco/registry.ts";
import {
  DecoSession,
  sessionConfigFromEnv,
  type SessionDeps,
  type SessionState,
} from "../../src/server/deco/session.ts";
import { loadDotEnv, parseEnv, type Env } from "../../src/server/env.ts";
import type { DiagnosticsProbe } from "../../src/server/features/connectivity/connectivity.ts";
import { createSystemProbe } from "../../src/server/features/connectivity/probe.ts";
import {
  createDiagnostics,
  DiagnosticsTooSoonError,
} from "../../src/server/features/diagnostics/diagnostics.ts";
import { createHistoryLoop } from "../../src/server/features/diagnostics/historyLoop.ts";
import { deriveOutages } from "../../src/server/features/diagnostics/historyOutages.ts";
import { createReads, ReadsUnavailableError } from "../../src/server/features/reads.ts";
import { localHostNets } from "../../src/server/hostNets.ts";
import { limits } from "../../src/server/limits.ts";
import { redact, registerSecrets } from "../../src/server/log.ts";
import { diagSamplesRepo, type DiagSample } from "../../src/server/repos/diagSamplesRepo.ts";
import { loginLockRepo } from "../../src/server/repos/loginLockRepo.ts";
import { Redactor } from "../fixtures/redact.ts";
import { claimLiveDb, liveDbRefusal, panelServerProbe } from "./lib/preflight.ts";
import { LOCK_MESSAGE } from "./snapshot.ts";

// Every router read this script (and a diagnostics run) causes. All must be registry reads.
export const WATCH_READS = ["INTERNET_GET", "DEVICE_LIST_GET"] as const;
export const DIAG_READS = [
  "INTERNET_GET",
  "IPV4_GET",
  "IPV6_GET",
  "DEVICE_LIST_GET",
  "DEVICE_SIGNAL_LEVEL_LIST_GET",
  "FIXED_WAN_PORT_GET",
] as const;

// Refuses a name that is not a registered read (a write, a typo, an unknown opcode).
export function assertReadOnly(names: readonly string[]): void {
  for (const name of names) {
    const entry = getEntry(name);
    if (!entry || entry.kind !== "read") {
      throw new Error(`live:diagnostics is read-only: "${name}" is not a registry read`);
    }
  }
}

// The only port this script uses: reads of registry reads, nothing else.
export function readOnlyPort(inner: Pick<RouterPort, "read">): RouterPort {
  return {
    read(name, opts) {
      assertReadOnly([name]);
      return inner.read(name, opts);
    },
    write() {
      throw new Error("live:diagnostics is read-only: it never sends a write");
    },
  };
}

// --- Router status, as the Deco reports it (these values become fixtures) ---

export type FamilyStatus = {
  inetStatus: string | null;
  dialStatus: string | null;
  connectType: string | null;
  errorCode: number | null;
};
export type NodeStatus = {
  role: string | null;
  inetStatus: string | null;
  inetErrorMsg: string | null;
  groupStatus: string | null;
  speedDiagnose: boolean | null;
};
export type RouterStatus = {
  linkStatus: string | null;
  ipv4: FamilyStatus | null;
  ipv6: FamilyStatus | null;
  nodes: NodeStatus[];
};

const family = (f: z.infer<typeof internetResultSchema>["ipv4"]): FamilyStatus | null =>
  f
    ? {
        inetStatus: f.inet_status ?? null,
        dialStatus: f.dial_status ?? null,
        connectType: f.connect_type ?? null,
        errorCode: f.error_code ?? null,
      }
    : null;

// Null for a read that did not parse or was not made.
export function routerStatusOf(internet: unknown, devices: unknown): RouterStatus | null {
  const i = internetResultSchema.safeParse(internet);
  const d = deviceListResultSchema.safeParse(devices);
  if (!i.success && !d.success) return null;
  return {
    linkStatus: i.success ? (i.data.link_status ?? null) : null,
    ipv4: i.success ? family(i.data.ipv4) : null,
    ipv6: i.success ? family(i.data.ipv6) : null,
    nodes: d.success
      ? d.data.device_list.map((n) => ({
          role: n.role ?? null,
          inetStatus: n.inet_status ?? null,
          inetErrorMsg: n.inet_error_msg ?? null,
          groupStatus: n.group_status ?? null,
          speedDiagnose: n.speed_diagnose ?? null,
        }))
      : [],
  };
}

// Every distinct raw value seen per field (fixtures need the exact strings).
export function collectDistinct(statuses: readonly (RouterStatus | null)[]) {
  const sets = new Map<string, Set<string | number | boolean>>();
  const add = (key: string, v: string | number | boolean | null) => {
    if (v === null) return;
    (sets.get(key) ?? sets.set(key, new Set()).get(key)!).add(v);
  };
  for (const s of statuses) {
    if (!s) continue;
    add("link_status", s.linkStatus);
    for (const [name, f] of [
      ["ipv4", s.ipv4],
      ["ipv6", s.ipv6],
    ] as const) {
      add(`${name}.inet_status`, f?.inetStatus ?? null);
      add(`${name}.dial_status`, f?.dialStatus ?? null);
      add(`${name}.connect_type`, f?.connectType ?? null);
      add(`${name}.error_code`, f?.errorCode ?? null);
    }
    for (const n of s.nodes) {
      add("node.inet_status", n.inetStatus);
      add("node.inet_error_msg", n.inetErrorMsg);
      add("node.group_status", n.groupStatus);
      add("node.speed_diagnose", n.speedDiagnose);
    }
  }
  return Object.fromEntries([...sets].map(([k, v]) => [k, [...v]]));
}

const pct = (v: number | null) => (v === null ? "-" : `${Math.round(v)}%`);
const clock = (ts: number) => `${new Date(ts).toISOString().slice(11, 19)}Z`;

// One watch line: time, inet/dial/link, inet_error_msg per node, error_code, gateway/public loss.
export function formatSampleLine(sample: DiagSample, status: RouterStatus | null): string {
  const nodes = status?.nodes.length
    ? status.nodes.map((n) => `${n.role ?? "?"}:${n.inetErrorMsg ?? "-"}`).join(",")
    : "-";
  const code = status?.ipv4?.errorCode ?? "-";
  return (
    `${clock(sample.ts)} inet=${sample.inetStatus ?? "-"} dial=${sample.dialStatus ?? "-"} ` +
    `link=${sample.linkStatus ?? "-"} node_err=[${nodes}] error_code=${code} ` +
    `loss gateway=${pct(sample.gatewayLoss)} public4=${pct(sample.v4Loss)} public6=${pct(sample.v6Loss)}`
  );
}

// --- Operator commands (stdin lines: `diag`, `done`) ---

export class CommandQueue {
  readonly #lines: string[] = [];
  #wake: (() => void) | null = null;
  push(line: string): void {
    const word = line.trim().toLowerCase();
    if (word) this.#lines.push(word);
    this.#wake?.();
  }
  take(): string | undefined {
    return this.#lines.shift();
  }
  // Resolves after `ms`, or sooner when a line arrives or the signal aborts.
  wait(ms: number, signal?: AbortSignal): Promise<void> {
    if (this.#lines.length > 0 || signal?.aborted) return Promise.resolve();
    return new Promise((resolve) => {
      const finish = () => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", finish);
        this.#wake = null;
        resolve();
      };
      const timer = setTimeout(finish, Math.max(0, ms));
      this.#wake = finish;
      signal?.addEventListener("abort", finish, { once: true });
    });
  }
}

// --- The record (redacted: no MACs, ids, public IPs, PPPoE names) ---

export type RecordInput = Record<string, unknown>;

// One Redactor for the whole record, so the same address keeps the same placeholder; then the
// log redactor over the text (registered secrets, any stray MAC).
export function redactRecord(rec: RecordInput): string {
  return redact(JSON.stringify(new Redactor().redact(rec), null, 2));
}

// The session states in which the run cannot go on (the user has to act).
const STOP_STATES: ReadonlySet<SessionState> = new Set([
  "login_locked",
  "host_key_changed",
  "app_holds_session",
  "released_for_app",
  "tls_only",
  "not_configured",
]);

export const READY_CHECKLIST = [
  "every other panel server (a container on another host too) is stopped",
  "the Deco app is closed",
  "the panel host is on Ethernet",
  "the WAN cable is labelled and goes back into the same Deco port",
] as const;

export type DiagnosticsRunDeps = {
  env: Env;
  // The LIVE database (dbFileFor("live")); tests pass a temp one.
  db: Db;
  // Tests: whether a panel server is running (default: its port on this host answers).
  panelRunning?: () => Promise<boolean>;
  // Builds the session; `extra` carries singleLogin: true. Tests point it at the fake Deco.
  makeSession?: (extra: Pick<SessionDeps, "singleLogin">) => DecoSession;
  probe?: DiagnosticsProbe;
  commands: CommandQueue;
  // Aborts the watch (SIGINT); the record is still written.
  signal?: AbortSignal;
  maxMs?: number;
  outDir?: string;
  now?: () => number;
  print?: (line: string) => void;
};

export type DiagnosticsRunResult = { exitCode: number; file: string | null };

export async function runDiagnostics(deps: DiagnosticsRunDeps): Promise<DiagnosticsRunResult> {
  const print = (line: string) => (deps.print ?? console.log)(redact(line));
  const now = deps.now ?? Date.now;
  const refuse = (why: string): DiagnosticsRunResult => {
    print(`Refusing to run: ${why}`);
    return { exitCode: 2, file: null };
  };
  if (deps.env.DECO_MODE !== "live") return refuse("set DECO_MODE=live.");
  assertReadOnly([...WATCH_READS, ...DIAG_READS]);
  // The registry holds writes too; this script never names one.
  if (!REGISTRY.some((e) => e.kind === "read")) return refuse("no registry reads.");
  if (loginLockRepo.get(deps.db).locked) return refuse("logins are locked; see the runbook.");
  // A job in flight or waiting for Keep/Revert, or a panel answering its port: not now.
  const busy = await liveDbRefusal(deps.db, deps.panelRunning ?? panelServerProbe(deps.env));
  if (busy) return refuse(busy);

  // Nothing is sent before the operator confirms the setup.
  print("Before the first login, check that:");
  for (const item of READY_CHECKLIST) print(`  - ${item}`);
  print("Answer `ready` to log in (or `done` to cancel).");
  for (;;) {
    if (deps.signal?.aborted) return refuse("interrupted before the first login.");
    const cmd = deps.commands.take();
    if (cmd === "ready") break;
    if (cmd === "done") return refuse("cancelled before the first login.");
    if (cmd !== undefined) print(`unknown answer "${cmd}" (use ready or done)`);
    else await deps.commands.wait(limits.liveDiagReadyPollMs, deps.signal);
  }

  const session =
    deps.makeSession?.({ singleLogin: true }) ??
    new DecoSession({
      db: deps.db,
      config: sessionConfigFromEnv(deps.env),
      singleLogin: true,
    } satisfies SessionDeps);
  const port = readOnlyPort(createLivePort(session));
  const reads = createReads({ port, session: { status: () => session.status() }, now });
  const probe = deps.probe ?? createSystemProbe();
  const targets = {
    publicV4: deps.env.DIAG_PUBLIC_V4,
    publicV6: deps.env.DIAG_PUBLIC_V6,
    dnsName: deps.env.DIAG_DNS_NAME,
  };
  const diagnostics = createDiagnostics({
    reads,
    probe,
    hostNets: localHostNets,
    targets,
    decoHost: deps.env.DECO_HOST,
    now,
  });
  const history = createHistoryLoop({
    db: deps.db,
    probe,
    reads,
    targets,
    decoHost: deps.env.DECO_HOST,
    now,
  });

  const startedAt = now();
  const intervalMs = Math.max(limits.diagHistoryIntervalMs, limits.fastPollMs);
  const maxMs = deps.maxMs ?? limits.liveDiagWatchMaxMs;
  const runs: { trigger: "baseline" | "operator"; at: number; result: DiagnosticsResult }[] = [];
  const watched: { sample: DiagSample; router: RouterStatus | null }[] = [];
  const transitions: {
    ts: number;
    router: RouterStatus | null;
    internet: unknown;
    devices: unknown;
  }[] = [];
  let lastFingerprint: string | null = null;
  let stoppedBecause: string | null = null;
  let exitCode = 0;

  const runDiag = async (trigger: "baseline" | "operator") => {
    try {
      const result = await diagnostics.run();
      runs.push({ trigger, at: now(), result });
      const v = result.verdict;
      print(`diagnostics (${trigger}): ${v.outcome}, layer ${v.layer ?? "none"}: ${v.title}`);
      for (const c of result.checks) print(`  [${c.status}] ${c.id}: ${c.evidence}`);
    } catch (err) {
      print(
        err instanceof DiagnosticsTooSoonError
          ? `diagnostics: too soon, try again at ${clock(err.retryAt)}`
          : `diagnostics failed: ${redact(err)}`,
      );
    }
  };

  const tryRead = async (name: string): Promise<{ value: unknown; stale: boolean } | null> => {
    try {
      const r = await reads.get(name);
      return { value: r.value, stale: r.stale };
    } catch (err) {
      if (err instanceof ReadsUnavailableError) return null;
      throw err;
    }
  };

  let file: string | null = null;
  const body = async (): Promise<void> => {
    // Phase 1: the one login (the first read), then the baseline run.
    const first = await tryRead("INTERNET_GET");
    const status = session.status();
    if (!first) {
      if (status.state === "login_locked") print(LOCK_MESSAGE);
      print(`Could not read the Deco: the link is ${status.state}. Nothing else was tried.`);
      exitCode = 1;
      stoppedBecause = `no first read (${status.state})`;
      return;
    }
    print(
      `firmware: ${status.firmware ?? "unknown"}; read-only: ${status.readOnly ? "yes" : "no"}`,
    );
    if (status.readOnlyReason) print(`note: ${status.readOnlyReason} (reads are not affected)`);
    print("phase 1: baseline");
    await runDiag("baseline");

    // Phase 2: watch.
    print(
      `phase 2: watch every ${Math.round(intervalMs / 1000)} s for up to ${Math.round(maxMs / 60_000)} min. ` +
        "Pull the cable, then answer `diag`; plug it back in, then answer `done`.",
    );
    const deadline = startedAt + maxMs;
    let nextAt = now();
    let done = false;
    while (!done) {
      const stopWhy = deps.signal?.aborted
        ? "interrupted"
        : now() >= deadline
          ? "time is up"
          : null;
      if (stopWhy) {
        stoppedBecause = stopWhy;
        break;
      }
      if (now() >= nextAt) {
        const tickStart = now();
        const [internet, devices] = await Promise.all(WATCH_READS.map(tryRead));
        const router = routerStatusOf(internet?.value, devices?.value);
        await history.tick();
        const sample = diagSamplesRepo.range(deps.db, tickStart, now()).at(-1);
        if (sample) {
          watched.push({ sample, router });
          const print1 = formatSampleLine(sample, router);
          const stale = internet?.stale || devices?.stale || !internet || !devices;
          print(stale ? `${print1}  (router status not fresh)` : print1);
          const fingerprint = JSON.stringify(router);
          if (fingerprint !== lastFingerprint) {
            lastFingerprint = fingerprint;
            transitions.push({
              ts: sample.ts,
              router,
              internet: internet?.value ?? null,
              devices: devices?.value ?? null,
            });
          }
        }
        nextAt = tickStart + intervalMs;
        const state = session.status().state;
        if (STOP_STATES.has(state)) {
          stoppedBecause = `the Deco link is ${state}`;
          exitCode = 1;
          break;
        }
      }
      for (let cmd = deps.commands.take(); cmd !== undefined; cmd = deps.commands.take()) {
        if (cmd === "done") done = true;
        else if (cmd === "diag") await runDiag("operator");
        else print(`unknown answer "${cmd}" (use diag or done)`);
      }
      if (!done) await deps.commands.wait(nextAt - now(), deps.signal);
    }
    if (done) stoppedBecause = "operator said done";
  };

  try {
    await body();
  } finally {
    // Phase 3, even after an interrupt or an error: always let go of the Deco's one session.
    history.stop();
    try {
      file = writeRecord();
    } finally {
      await session.close();
      print("session released");
    }
  }
  return { exitCode, file };

  function writeRecord(): string | null {
    if (runs.length === 0 && watched.length === 0) return null;
    const samples = watched.map((w) => w.sample);
    const endedAt = now();
    const { outages } = deriveOutages(samples, {
      intervalMs: limits.diagHistoryIntervalMs,
      gapMs: limits.diagHistoryGapMs,
      now: endedAt,
    });
    print(`outages derived from the samples: ${outages.length}`);
    for (const o of outages) {
      print(
        `  ${clock(o.start)} to ${o.end === null ? "still open" : clock(o.end)}: ${o.layer}, ${o.cause} (${o.source})`,
      );
    }
    const status = session.status();
    const rec: RecordInput = {
      startedAtUtc: new Date(startedAt).toISOString(),
      endedAtUtc: new Date(endedAt).toISOString(),
      firmware: status.firmware,
      readOnly: status.readOnly,
      stoppedBecause,
      intervalMs,
      verdicts: runs.map((r) => ({
        trigger: r.trigger,
        at: new Date(r.at).toISOString(),
        verdict: r.result.verdict,
      })),
      diagnostics: runs.map((r) => ({ trigger: r.trigger, result: r.result })),
      samples: watched.map((w) => ({ ...w.sample, router: w.router })),
      distinctRouterValues: collectDistinct(watched.map((w) => w.router)),
      transitions,
      outages,
    };
    const dir = deps.outDir ?? join("data", "diag-verify");
    mkdirSync(dir, { recursive: true });
    const path = join(dir, `${new Date(startedAt).toISOString().replace(/[:.]/g, "-")}.json`);
    writeFileSync(path, `${redactRecord(rec)}\n`);
    print(`redacted record: ${path}`);
    return path;
  }
}

async function main(): Promise<void> {
  loadDotEnv();
  const env = parseEnv();
  registerSecrets(env);
  if (env.DECO_MODE !== "live") {
    console.log("live:diagnostics talks to the real Deco: set DECO_MODE=live. Refusing to run.");
    process.exitCode = 2;
    return;
  }
  const at = process.argv.indexOf("--max-minutes");
  const minutes = at === -1 ? undefined : Number(process.argv[at + 1]);
  if (minutes !== undefined && !(minutes > 0 && minutes * 60_000 <= limits.liveDiagWatchCapMs)) {
    console.log(
      `--max-minutes needs a number between 0 and ${limits.liveDiagWatchCapMs / 60_000}. Nothing was sent.`,
    );
    process.exitCode = 2;
    return;
  }
  const commands = new CommandQueue();
  const rl = createInterface({ input: process.stdin });
  rl.on("line", (line) => commands.push(line));
  const abort = new AbortController();
  const onSignal = () => abort.abort();
  process.once("SIGINT", onSignal);
  process.once("SIGTERM", onSignal);
  claimLiveDb(env);
  const db = openDb(env.DATA_DIR, env.MIGRATIONS_DIR, dbFileFor("live"));
  try {
    const { exitCode } = await runDiagnostics({
      env,
      db,
      commands,
      signal: abort.signal,
      maxMs: minutes === undefined ? undefined : minutes * 60_000,
      outDir: join(env.DATA_DIR, "diag-verify"),
    });
    process.exitCode = exitCode;
  } finally {
    rl.close();
    closeDb(db);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err: unknown) => {
    console.error(redact(err));
    process.exitCode = 1;
  });
}
