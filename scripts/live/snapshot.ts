// live:snapshot -- ONE login to the real Deco, every `m4-read` registry entry
// (but those marked `onDemand`, read only with --only) read through RouterPort, each saved to the `snapshots` table (the write
// gate's undo data) and to a redacted JSON export under data/snapshots/<iso>/.
// Then the session is released (the SSH link closed) and the script exits.
//
//   vp run live:snapshot [--only IPV6_GET,INTERNET_GET]   (--only reads just those
//                                registered reads, e.g. to record the IPv6 "on" shape;
//                                IPv6 addresses are redacted in the export)
//                               (needs DECO_MODE=live, DECO_HOST, DECO_EMAIL,
//                                DECO_PASSWORD; close the Deco app first)
//
// Safety: reads only, through the registry. A login the Deco rejects prints the
// lock message and exits non-zero; nothing is retried. If the link drops half
// way the script stops: it never logs in a second time.
//
// Run attended, with the owner's go-ahead.

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { closeDb, openDb, type Db } from "../../src/server/db/client.ts";
import { createLivePort } from "../../src/server/deco/port.ts";
import { REGISTRY } from "../../src/server/deco/registry.ts";
import {
  DecoSession,
  SessionUnavailableError,
  type SessionDeps,
  sessionConfigFromEnv,
} from "../../src/server/deco/session.ts";
import {
  AuthRejectedError,
  BusinessStatusError,
  NakError,
  NotImplementedError,
  RouterRejectedError,
} from "../../src/server/deco/transport.ts";
import { loadDotEnv, parseEnv, type Env } from "../../src/server/env.ts";
import { redact, registerSecrets } from "../../src/server/log.ts";
import { FAST_READS } from "../../src/server/features/reads.ts";
import { snapshotsRepo } from "../../src/server/repos/snapshotsRepo.ts";
import { Redactor } from "../fixtures/redact.ts";
import { claimLiveDb, liveDbRefusal, panelServerProbe } from "./lib/preflight.ts";

export const LOCK_MESSAGE =
  "The Deco rejected the login. Logins are now locked and nothing was retried. " +
  "Check DECO_PASSWORD by logging in with it in the Deco app. Until the panel's unlock route " +
  "exists, unlock by hand, only after the password was checked: " +
  'sqlite3 "$DATA_DIR/deco-panel.db" "DELETE FROM login_lock;"';

export type SnapshotOutcome = "answered" | "absent" | "rejected" | "error";

export type SnapshotSummary = {
  firmware: string | null;
  readOnly: boolean;
  counts: Record<SnapshotOutcome, number>;
  // name -> outcome, in opcode order
  entries: Record<string, SnapshotOutcome>;
  // Set when the run stopped before every read was tried.
  stoppedBecause: string | null;
  // name -> wall time of the read (queue gap included; the first one includes the login) and
  // the size of the answer as JSON (0 when it failed). Sizes only, never contents.
  timings: Record<string, { ms: number; bytes: number }>;
};

export type SnapshotDeps = {
  env: Env;
  db: Db;
  // Builds the session; defaults to a live session from env. Tests point it at
  // the fake Deco.
  // `extra` carries singleLogin: true, which the session must be built with.
  makeSession?: (extra: Pick<SessionDeps, "singleLogin">) => DecoSession;
  // Read only these registered reads (--only); default all m4-read reads not marked onDemand.
  only?: string[];
  // Folder that receives data/snapshots/<iso>/ (default ./data/snapshots).
  outRoot?: string;
  now?: () => number;
  print?: (line: string) => void;
  // Is a panel server answering on this host? Tests replace it.
  panelRunning?: () => Promise<boolean>;
};

export type SnapshotResult = {
  exitCode: number;
  summary: SnapshotSummary | null;
  dir: string | null;
};

// The router answered this opcode with a refusal (error_code, status, NAK).
export const isRejection = (err: unknown) =>
  err instanceof RouterRejectedError ||
  err instanceof BusinessStatusError ||
  err instanceof NakError;

export async function runSnapshot(deps: SnapshotDeps): Promise<SnapshotResult> {
  const print = deps.print ?? ((line) => console.log(line));
  const now = deps.now ?? Date.now;
  if (deps.env.DECO_MODE !== "live") {
    print("live:snapshot talks to the real Deco: set DECO_MODE=live. Refusing to run.");
    return { exitCode: 2, summary: null, dir: null };
  }

  if (deps.only && deps.only.length === 0) {
    print("--only needs a comma-separated list of registry read names. Nothing was sent.");
    return { exitCode: 2, summary: null, dir: null };
  }
  const unknown = (deps.only ?? []).filter(
    (n) =>
      !REGISTRY.some(
        (e) => e.kind === "read" && e.grade === "m4-read" && !e.userAction && e.name === n,
      ),
  );
  if (unknown.length > 0) {
    print(`--only names no m4-read registry read: ${unknown.join(", ")}. Nothing was sent.`);
    return { exitCode: 2, summary: null, dir: null };
  }

  const busy = await liveDbRefusal(deps.db, deps.panelRunning ?? panelServerProbe(deps.env));
  if (busy) {
    print(`Refusing to run: ${busy}`);
    return { exitCode: 2, summary: null, dir: null };
  }

  // One login only: if the link drops mid-run the session throws instead of
  // logging in again.
  const single = { singleLogin: true };
  const session =
    deps.makeSession?.(single) ??
    new DecoSession({ db: deps.db, config: sessionConfigFromEnv(deps.env), ...single });
  const port = createLivePort(session);
  const reads = REGISTRY.filter(
    (e) =>
      e.kind === "read" &&
      e.grade === "m4-read" &&
      // An action (Network Optimization's scan) is never part of a snapshot.
      !e.userAction &&
      (deps.only ? deps.only.includes(e.name) : !e.onDemand),
  ).toSorted((a, b) => a.opcode - b.opcode);
  const redactor = new Redactor();
  const startedAt = now();
  const dir = join(
    deps.outRoot ?? join("data", "snapshots"),
    new Date(startedAt).toISOString().replace(/[:.]/g, "-"),
  );
  const summary: SnapshotSummary = {
    firmware: null,
    readOnly: true,
    counts: { answered: 0, absent: 0, rejected: 0, error: 0 },
    entries: {},
    stoppedBecause: null,
    timings: {},
  };
  const exports: [string, unknown][] = [];

  try {
    for (const entry of reads) {
      const file = `0x${entry.opcode.toString(16).padStart(4, "0")}_${entry.name}.json`;
      let outcome: SnapshotOutcome = "answered";
      const readStart = now();
      try {
        const result = await port.read(entry.name);
        summary.timings[entry.name] = {
          ms: now() - readStart,
          bytes: Buffer.byteLength(JSON.stringify(result) ?? ""),
        };
        snapshotsRepo.insert(deps.db, {
          opcode: entry.opcode,
          name: entry.name,
          json: result,
          readAt: now(),
          firmware: session.status().firmware,
        });
        exports.push([file, redactor.redact(result)]);
      } catch (err) {
        if (err instanceof AuthRejectedError) {
          print(LOCK_MESSAGE);
          summary.stoppedBecause = "the Deco rejected the login";
          break;
        }
        summary.timings[entry.name] = { ms: now() - readStart, bytes: 0 };
        if (err instanceof NotImplementedError) outcome = "absent";
        else if (isRejection(err)) outcome = "rejected";
        else outcome = "error";
        summary.entries[entry.name] = outcome;
        summary.counts[outcome]++;
        // One opcode failing is fine while the link is up. Anything that left
        // no link (no login, host key, bye, closed) stops the run: never a
        // second login.
        const state = session.status().state;
        if (state !== "connected" || err instanceof SessionUnavailableError) {
          summary.stoppedBecause = `${err instanceof Error ? redact(err.message) : "failed"} (${state})`;
          break;
        }
        continue;
      }
      summary.entries[entry.name] = outcome;
      summary.counts[outcome]++;
    }
    const status = session.status();
    summary.firmware = status.firmware;
    summary.readOnly = status.readOnly;
  } finally {
    // Always let go of the Deco's one admin session.
    await session.close();
  }

  if (exports.length > 0) {
    mkdirSync(dir, { recursive: true });
    for (const [file, doc] of exports)
      writeFileSync(join(dir, file), `${JSON.stringify(doc, null, 2)}\n`);
    writeFileSync(join(dir, "summary.json"), `${JSON.stringify(summary, null, 2)}\n`);
  }

  const { counts } = summary;
  print(
    `answered ${counts.answered}, absent ${counts.absent}, rejected ${counts.rejected}, errors ${counts.error}`,
  );
  print(
    `firmware: ${summary.firmware ?? "unknown"}; read-only: ${summary.readOnly ? "yes" : "no"}`,
  );
  for (const outcome of ["absent", "rejected", "error"] as const) {
    const names = Object.entries(summary.entries)
      .filter(([, o]) => o === outcome)
      .map(([n]) => n);
    if (names.length) print(`${outcome}: ${names.join(", ")}`);
  }
  const cycle = (pick: (name: string) => boolean) => {
    const t = Object.entries(summary.timings).filter(([n]) => pick(n));
    return {
      reads: t.length,
      ms: t.reduce((a, [, v]) => a + v.ms, 0),
      bytes: t.reduce((a, [, v]) => a + v.bytes, 0),
    };
  };
  const fast = cycle((n) => FAST_READS.has(n));
  const all = cycle(() => true);
  print(`fast reads: ${fast.reads} reads, ${fast.ms} ms, ${fast.bytes} bytes`);
  print(
    `all reads: ${all.reads} reads, ${all.ms} ms, ${all.bytes} bytes (first read includes login)`,
  );
  if (exports.length > 0) print(`redacted export: ${dir}`);
  if (summary.stoppedBecause) print(`stopped early: ${summary.stoppedBecause}`);
  print("session released");
  const failed = summary.stoppedBecause !== null || counts.answered === 0;
  return { exitCode: failed ? 1 : 0, summary, dir: exports.length > 0 ? dir : null };
}

async function main(): Promise<void> {
  loadDotEnv();
  const env = parseEnv();
  registerSecrets(env);
  if (env.DECO_MODE !== "live") {
    console.log("live:snapshot talks to the real Deco: set DECO_MODE=live. Refusing to run.");
    process.exitCode = 2;
    return;
  }
  claimLiveDb(env);
  const db = openDb(env.DATA_DIR, env.MIGRATIONS_DIR);
  try {
    const at = process.argv.indexOf("--only");
    const value = process.argv[at + 1];
    const only =
      at === -1
        ? undefined
        : (value?.startsWith("--") ? "" : (value ?? "")).split(",").filter(Boolean);
    const { exitCode } = await runSnapshot({
      env,
      db,
      only,
      outRoot: join(env.DATA_DIR, "snapshots"),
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
