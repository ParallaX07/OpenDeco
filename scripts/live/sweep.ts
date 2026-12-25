// live:sweep -- ONE login to the real Deco for the reads that have never been answered on our
// M4: the registry's `inferred` reads, each with the registry's fixed body (none, or the app's
// own). One redacted JSON file per request under data/sweep/<iso>/ and a summary table; raw
// replies are never printed or stored (some carry accounts and typed text, so nothing goes to
// the snapshots table either).
//
//   vp run live:sweep --only MESSAGE_LIST_GET,DEFAULT_WEBSITE_APP_GET
//                               (--only is required: each read left is sent only when named,
//                                and MESSAGE_LIST_GET may mark messages as read)
//                               (needs DECO_MODE=live, DECO_HOST, DECO_EMAIL,
//                                DECO_PASSWORD; close the Deco app first)
//
// Safety: reads only, through the registry; requests are spaced by the transport
// (limits.minRequestGapMs). DEVICE_LIST_GET goes first: a firmware other than the recorded
// one stops the run before any unverified read. A refused (error_code, status, NAK) or absent
// (status 12) opcode is recorded and the run goes on; anything else (timeout, bad frame,
// dropped link, rejected login) stops it. Nothing is retried, no second login.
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
  type SessionDeps,
  sessionConfigFromEnv,
} from "../../src/server/deco/session.ts";
import {
  AuthRejectedError,
  BusinessStatusError,
  NotImplementedError,
  RouterRejectedError,
} from "../../src/server/deco/transport.ts";
import { loadDotEnv, parseEnv, type Env } from "../../src/server/env.ts";
import { redact, registerSecrets } from "../../src/server/log.ts";
import { Redactor } from "../fixtures/redact.ts";
import { claimLiveDb, liveDbRefusal, panelServerProbe } from "./lib/preflight.ts";
import { LOCK_MESSAGE, isRejection, type SnapshotOutcome } from "./snapshot.ts";

export const SWEEP_READS = REGISTRY.filter(
  (e) => e.kind === "read" && e.grade === "inferred" && !e.userAction,
);

export type SweepRow = {
  opcode: string;
  name: string;
  // The fixed params sent; null for an empty read.
  body: unknown;
  outcome: SnapshotOutcome;
  errorCode: number | null;
  keys: string[];
};

export type SweepDeps = {
  env: Env;
  db: Db;
  // Tests point this at the fake Deco. `extra` must be passed to the session.
  makeSession?: (extra: Pick<SessionDeps, "singleLogin" | "inferredReads">) => DecoSession;
  only?: string[];
  // Folder that receives <iso>/ (default ./data/sweep).
  outRoot?: string;
  now?: () => number;
  print?: (line: string) => void;
  // Is a panel server answering on this host? Tests replace it.
  panelRunning?: () => Promise<boolean>;
};

export type SweepResult = {
  exitCode: number;
  firmware: string | null;
  rows: SweepRow[];
  dir: string | null;
  stoppedBecause: string | null;
};

const refused = (): SweepResult => ({
  exitCode: 2,
  firmware: null,
  rows: [],
  dir: null,
  stoppedBecause: null,
});

const topKeys = (doc: unknown): string[] =>
  Array.isArray(doc)
    ? [`[${doc.length} items]`]
    : doc !== null && typeof doc === "object"
      ? Object.keys(doc)
      : [];

export async function runSweep(deps: SweepDeps): Promise<SweepResult> {
  const print = deps.print ?? ((line) => console.log(line));
  if (deps.env.DECO_MODE !== "live") {
    print("live:sweep talks to the real Deco: set DECO_MODE=live. Refusing to run.");
    return refused();
  }
  const unknown = (deps.only ?? []).filter((n) => !SWEEP_READS.some((e) => e.name === n));
  if (!deps.only?.length || unknown.length > 0) {
    print(
      `--only is required and takes a comma-separated list of: ${SWEEP_READS.map((e) => e.name).join(", ")}. ` +
        "Nothing was sent.",
    );
    return refused();
  }

  const busy = await liveDbRefusal(deps.db, deps.panelRunning ?? panelServerProbe(deps.env));
  if (busy) {
    print(`Refusing to run: ${busy}`);
    return refused();
  }

  const extra = { singleLogin: true, inferredReads: true };
  const session =
    deps.makeSession?.(extra) ??
    new DecoSession({ db: deps.db, config: sessionConfigFromEnv(deps.env), ...extra });
  const port = createLivePort(session);
  const redactor = new Redactor({ strict: true });
  const dir = join(
    deps.outRoot ?? join("data", "sweep"),
    new Date((deps.now ?? Date.now)()).toISOString().replace(/[:.]/g, "-"),
  );
  const only = deps.only;
  const requests = SWEEP_READS.filter((e) => only.includes(e.name))
    .toSorted((a, b) => a.opcode - b.opcode)
    .flatMap((entry) =>
      (entry.params ?? [null]).map((body, variant) => ({ entry, body, variant })),
    );
  const rows: SweepRow[] = [];
  let stoppedBecause: string | null = null;
  let firmware: string | null = null;
  const why = (err: unknown) => {
    if (err instanceof AuthRejectedError) {
      print(LOCK_MESSAGE);
      return "the Deco rejected the login";
    }
    return `${err instanceof Error ? redact(err.message) : "failed"} (${session.status().state})`;
  };

  try {
    try {
      await port.read("DEVICE_LIST_GET");
      const status = session.status();
      firmware = status.firmware;
      if (status.readOnly)
        stoppedBecause = `no unverified read sent: ${status.readOnlyReason ?? "read-only"}`;
    } catch (err) {
      stoppedBecause = why(err);
    }
    for (const { entry, body, variant } of stoppedBecause ? [] : requests) {
      const opcode = `0x${entry.opcode.toString(16).padStart(4, "0")}`;
      const row: SweepRow = {
        opcode,
        name: entry.name,
        body,
        outcome: "answered",
        errorCode: null,
        keys: [],
      };
      try {
        const doc = redactor.redact(await port.read(entry.name, { variant }));
        row.keys = topKeys(doc);
        // one file per request
        const suffix = variant > 0 ? `_${variant}` : "";
        mkdirSync(dir, { recursive: true });
        writeFileSync(
          join(dir, `${opcode}_${entry.name}${suffix}.json`),
          `${JSON.stringify(doc ?? null, null, 2)}\n`,
        );
      } catch (err) {
        const answeredNo = err instanceof NotImplementedError || isRejection(err);
        row.outcome =
          err instanceof NotImplementedError ? "absent" : answeredNo ? "rejected" : "error";
        if (err instanceof RouterRejectedError) row.errorCode = err.errorCode;
        else if (err instanceof BusinessStatusError) row.errorCode = err.status;
        rows.push(row);
        // Only the router saying no lets the run go on: after a timeout or a bad frame the
        // link may look connected while the Deco is still busy with that request.
        if (answeredNo && session.status().state === "connected") continue;
        stoppedBecause = why(err);
        break;
      }
      rows.push(row);
    }
  } finally {
    // Always let go of the Deco's one admin session.
    await session.close();
  }

  print(`firmware: ${firmware ?? "unknown"}`);
  print("| opcode | name | body | outcome | error_code | top-level keys |");
  print("|---|---|---|---|---|---|");
  for (const r of rows) {
    print(
      `| ${r.opcode} | ${r.name} | ${r.body ? JSON.stringify(r.body) : "-"} | ${r.outcome} | ` +
        `${r.errorCode ?? "-"} | ${r.keys.join(", ") || "-"} |`,
    );
  }
  const answered = rows.filter((r) => r.outcome === "answered").length;
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, "summary.json"),
    `${JSON.stringify({ firmware, rows, stoppedBecause }, null, 2)}\n`,
  );
  print(`redacted export: ${dir}`);
  if (stoppedBecause) print(`stopped early: ${stoppedBecause}`);
  print("session released");
  return {
    exitCode: stoppedBecause !== null || answered === 0 ? 1 : 0,
    firmware,
    rows,
    dir,
    stoppedBecause,
  };
}

async function main(): Promise<void> {
  loadDotEnv();
  const env = parseEnv();
  registerSecrets(env);
  if (env.DECO_MODE !== "live") {
    console.log("live:sweep talks to the real Deco: set DECO_MODE=live. Refusing to run.");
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
    const { exitCode } = await runSweep({ env, db, only, outRoot: join(env.DATA_DIR, "sweep") });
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
