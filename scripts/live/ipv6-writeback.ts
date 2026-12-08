// live:ipv6-writeback -- an IDEMPOTENT IPV6_SET: read IPV6_GET, send back the
// setting it already has, read back, verify. Nothing about the router's IPv6
// state is meant to change; it proves the write path (and, with IPv6 on, the
// on-shape) on our M4. Body source: docs/protocol/ipv6.md.
//
//   vp run live:ipv6-writeback --link ethernet --confirm ipv6 [--yes] [--dry-run]
//   vp run live:ipv6-writeback --dry-run --from <redacted IPV6_GET json>   (offline: no login)
//
//   needs DECO_MODE=live, DECO_HOST, DECO_EMAIL, DECO_PASSWORD (not for --from);
//   close the Deco app first; the panel host on Ethernet; the user at home.
//
// Off (the read is exactly {enable_ipv6:false}): sends
//   {"operation":"set","params":{"enable_ipv6":false}}     (X60-verified shape)
// On: a fresh body built from the read with only the keys the app sends for
// that dial type (never read-only keys: ip_info.ip, lan.ip, lan.prefix,
// wan_version). A read the doc cannot map is refused, never guessed.
//
// Safety: IPV6_SET is disruptive and guarded. It goes through the write gate
// (snapshot, typed confirmation word, send, verify the keys sent, audit). A
// failed verify stops all writes (no automatic restore). The first login is
// never retried (a rejection locks logins); the gate may log in once more
// after the write if the port closed and reopened, as the canary does.
// The gate refuses to send if its fresh IPV6_GET differs from the read the
// body was built from. Run by the orchestrating session only, with the user present.

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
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
import { createGate } from "../../src/server/gate/jobs.ts";
import { createLockout } from "../../src/server/gate/lockout.ts";
import { GateRefusedError, policyRepo } from "../../src/server/gate/policy.ts";
import { leafPaths } from "../../src/server/gate/verify.ts";
import { limits } from "../../src/server/limits.ts";
import { redact, registerSecrets } from "../../src/server/log.ts";
import { loginLockRepo } from "../../src/server/repos/loginLockRepo.ts";
import { IN_FLIGHT, writeJobsRepo } from "../../src/server/repos/writeJobsRepo.ts";
import { Redactor } from "../fixtures/redact.ts";
import type { PhaseTiming } from "./canary-led.ts";
import { LOCK_MESSAGE } from "./snapshot.ts";

// docs/safety.md, Recovery runbook, "A setting looks wrong after a write".
export const RUNBOOK =
  "IPv6 looks wrong after the write: writes are stopped. Check Deco app -> Internet Connection -> " +
  "IPv6 -> Internet Settings and set it back there (the panel's own manual restore body is " +
  '{"operation":"set","params":{"enable_ipv6":false}}). Check IPv4 internet is still up. ' +
  "Don't retry the write-back.";

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => v !== null && typeof v === "object" && !Array.isArray(v);

export type BodyResult =
  | { ok: true; kind: "off" | "on"; body: WriteBody }
  | { ok: false; why: string };

const DIAL_TYPES = ["dynamic_ipv6", "pppoev6", "6to4", "bridge"];
const GET_ADDR_TYPES = ["auto", "stateful", "stateless", "non_address"];
const ASSIGNED_TYPES = ["nd_proxy", "slaac", "dhcpv6", "rdnss"];
const TOP_KEYS = ["enable_ipv6", "wan_version", "wan", "lan"];
const WAN_KEYS = [
  "dial_type",
  "get_addr_type",
  "enable_prefix_delegation",
  "enable_auto_dns",
  "enable_share_ipv4",
  "user_info",
  "ip_info",
];
const LAN_KEYS = ["assigned_type", "ip", "prefix"];
const IP_INFO_KEYS = ["ip", "dns1", "dns2"];

const unknownKeys = (o: Obj, known: string[]) => Object.keys(o).filter((k) => !known.includes(k));

// The write-back body for an IPV6_GET result, from the read alone, in the
// app's shape (docs/protocol/ipv6.md "ON: the app sends ..."). Pure.
export function buildWritebackBody(read: unknown): BodyResult {
  const no = (why: string): BodyResult => ({ ok: false, why });
  if (!isObj(read)) return no("the read is not an object");
  const extra = unknownKeys(read, TOP_KEYS);
  if (extra.length > 0) return no(`unknown top-level keys: ${extra.join(", ")}`);
  if (typeof read.enable_ipv6 !== "boolean") return no("enable_ipv6 is not a boolean");
  const envelope = (params: Obj, kind: "off" | "on"): BodyResult => ({
    ok: true,
    kind,
    body: { operation: "set", params },
  });
  if (!read.enable_ipv6) {
    // Off: the only live-verified shape, and only for exactly this read.
    return Object.keys(read).length === 1
      ? envelope({ enable_ipv6: false }, "off")
      : no("IPv6 is off but the read carries more than enable_ipv6; not mapped");
  }

  // On. Older firmware (wan_version < 1) takes two requests: not supported.
  // Absent is accepted only with a `lan` object: our M4 (fw 1.8.2, on-read
  // 2026-12-08, docs/capabilities.md) reports `lan` and no `wan_version`, so it
  // is "v2" by the lan test and takes the one full {enable_ipv6, wan, lan} body.
  if (read.wan_version === undefined) {
    if (!isObj(read.lan)) return no("wan_version absent and no lan object; v2/older undecided");
  } else if (typeof read.wan_version !== "number" || read.wan_version < 1) {
    return no("wan_version < 1 (older firmware needs two requests); not supported");
  }
  const wan = read.wan;
  if (!isObj(wan)) return no("IPv6 is on but the read has no wan object");
  const wanExtra = unknownKeys(wan, WAN_KEYS);
  if (wanExtra.length > 0) return no(`unknown wan keys: ${wanExtra.join(", ")}`);
  const dial = wan.dial_type;
  if (typeof dial !== "string" || !DIAL_TYPES.includes(dial)) {
    return no(`wan.dial_type "${String(dial)}" is not one of ${DIAL_TYPES.join(", ")}`);
  }
  const bool = (k: string) => typeof wan[k] === "boolean";
  const sent: Obj = { dial_type: dial };

  if (dial !== "bridge") {
    if (!bool("enable_auto_dns")) return no("wan.enable_auto_dns is missing or not a boolean");
    sent.enable_auto_dns = wan.enable_auto_dns;
    if (wan.enable_auto_dns === false) {
      const ip = wan.ip_info;
      if (!isObj(ip) || unknownKeys(ip, IP_INFO_KEYS).length > 0) {
        return no("manual DNS: wan.ip_info is missing or has unknown keys");
      }
      if (typeof ip.dns1 !== "string" || ip.dns1 === "") return no("manual DNS without dns1");
      sent.ip_info = {
        dns1: ip.dns1,
        ...(typeof ip.dns2 === "string" && { dns2: ip.dns2 }),
      };
    } else if (isObj(wan.ip_info) && unknownKeys(wan.ip_info, IP_INFO_KEYS).length > 0) {
      return no("wan.ip_info has unknown keys");
    }
  }
  if (dial === "dynamic_ipv6" || dial === "pppoev6") {
    if (typeof wan.get_addr_type !== "string" || !GET_ADDR_TYPES.includes(wan.get_addr_type)) {
      return no("wan.get_addr_type is missing or not a known value");
    }
    sent.get_addr_type = wan.get_addr_type;
    if (wan.enable_prefix_delegation !== undefined) {
      if (!bool("enable_prefix_delegation")) return no("wan.enable_prefix_delegation not boolean");
      sent.enable_prefix_delegation = wan.enable_prefix_delegation;
    }
  }
  if (dial === "pppoev6") {
    // Credentials' encoding is unsettled (docs/protocol/ipv6.md): only the
    // Sync IPv4 Account case, which sends none.
    if (wan.enable_share_ipv4 !== true) {
      return no("pppoev6 without Sync IPv4 Account needs credentials; not supported");
    }
    sent.enable_share_ipv4 = true;
  }
  if (wan.user_info !== undefined && !(dial === "pppoev6" && wan.enable_share_ipv4 === true)) {
    return no("wan.user_info present; credentials are never echoed");
  }

  const params: Obj = { enable_ipv6: true, wan: sent };
  if (read.lan !== undefined && dial !== "bridge") {
    const lan = read.lan;
    if (!isObj(lan) || unknownKeys(lan, LAN_KEYS).length > 0) return no("lan has unknown keys");
    if (typeof lan.assigned_type !== "string" || !ASSIGNED_TYPES.includes(lan.assigned_type)) {
      return no("lan.assigned_type is missing or not a known value");
    }
    params.lan = { assigned_type: lan.assigned_type };
  }
  return envelope(params, "on");
}

export type Ipv6Deps = {
  env: Env;
  // The LIVE database (dbFileFor("live")); tests pass a temp one.
  db: Db;
  makeSession?: () => DecoSession;
  // Skips the prompt only. The word itself (--confirm) is always required.
  yes?: boolean;
  confirm?: string;
  dryRun?: boolean;
  // Required for a real write: --link ethernet.
  link?: string;
  ask?: (question: string) => Promise<string>;
  outDir?: string;
  now?: () => number;
  print?: (line: string) => void;
};

export type Ipv6Result = { exitCode: number; file: string | null; body: WriteBody | null };

// Offline: build and print the body for a saved (redacted) IPV6_GET. No login.
export function dryRunFromFile(path: string, print: (line: string) => void): Ipv6Result {
  const built = buildWritebackBody(JSON.parse(readFileSync(path, "utf8")) as unknown);
  if (!built.ok) {
    print(`Refusing: ${built.why}. Nothing would be sent.`);
    return { exitCode: 2, file: null, body: null };
  }
  print(`dry run (${built.kind}); would send IPV6_SET: ${JSON.stringify(built.body)}`);
  return { exitCode: 0, file: null, body: built.body };
}

export async function runIpv6Writeback(deps: Ipv6Deps): Promise<Ipv6Result> {
  const redactor = new Redactor();
  const print = (line: string) => (deps.print ?? console.log)(redact(line));
  const printJson = (v: unknown) => print(JSON.stringify(redactor.redact(v)));
  const now = deps.now ?? Date.now;
  const refuse = (why: string): Ipv6Result => {
    print(`Refusing to run: ${why}`);
    return { exitCode: 2, file: null, body: null };
  };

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

  // Timestamps relative to the write's ACK, as in the canary.
  let ackAt: number | null = null;
  const phase: PhaseTiming = {
    job: "flip",
    state: "queued",
    readAfterAckMs: null,
    readAfterAckSameLink: null,
    closedAfterMs: null,
    reopenedAfterMs: null,
    neverClosed: false,
    heldMs: null,
    probes: [],
  };
  const rel = () => now() - ackAt!;
  const port: RouterPort = {
    async read(name, opts) {
      const value = await inner.read(name, opts);
      if (ackAt !== null && phase.readAfterAckMs === null) {
        phase.readAfterAckMs = rel();
        phase.readAfterAckSameLink = Boolean(opts?.existingLinkOnly);
      }
      return value;
    },
    async write(name, body, opts) {
      try {
        return await inner.write(name, body, opts);
      } finally {
        ackAt = now();
      }
    },
  };
  const watched = {
    status: () => session.status(),
    async probeReachable() {
      const up = await session.probeReachable();
      if (ackAt !== null) {
        phase.probes.push({ atMs: rel(), up });
        if (!up && phase.closedAfterMs === null) phase.closedAfterMs = rel();
        else if (up && phase.closedAfterMs !== null && phase.reopenedAfterMs === null) {
          phase.reopenedAfterMs = rel();
        }
      }
      return up;
    },
  };
  const gate = createGate({
    db: deps.db,
    mode: "live",
    port,
    session: watched,
    lockout: createLockout(),
    enabledAreas: ["ipv6"],
    allowUnverified: true,
    holdFullWhenNeverClosed: true,
  });

  const startedAt = now();
  let exitCode = 0;
  let sent: WriteBody | null = null;
  let kind: string | null = null;
  let firmware: string | null = null;
  let jobState: string | null = null;
  let jobError: string | null = null;
  let ipv4: { before?: unknown; after?: unknown; changed?: boolean } = {};
  let readBack: unknown = null;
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
    let read: unknown;
    try {
      read = await inner.read("IPV6_GET");
    } catch (err) {
      if (err instanceof AuthRejectedError) {
        print(LOCK_MESSAGE);
        stop("the Deco rejected the login");
      } else stop(`could not read IPV6_GET: ${redact(err)}`);
      return { exitCode, file: null, body: null };
    }
    firmware = session.status().firmware;
    print("IPV6_GET (addresses redacted):");
    printJson(read);
    const built = buildWritebackBody(read);
    if (!built.ok) {
      stop(`the read cannot be mapped to a write-back body (${built.why}); nothing sent`);
      return { exitCode, file: null, body: null };
    }
    kind = built.kind;
    print(`${built.kind} write-back body (addresses redacted):`);
    printJson(built.body);
    if (deps.dryRun) {
      print("dry run: nothing was written");
      return { exitCode: 0, file: null, body: built.body };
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
      if ((await ask("Type the --confirm word to send this body: ")).trim() !== deps.confirm) {
        stop("not confirmed; nothing sent");
        return { exitCode: 2, file: null, body: null };
      }
    }

    try {
      ipv4.before = ipv4Of(await inner.read("INTERNET_GET"));
    } catch {
      // diagnostic only
    }
    let finished;
    try {
      ({ finished } = gate.submit({
        area: "ipv6",
        write: "IPV6_SET",
        read: "IPV6_GET",
        body: built.body,
        // Only the keys sent: the read-back may carry extra read-only keys.
        paths: leafPaths(built.body.params),
        disruptive: true,
        confirm: deps.confirm,
        expectedBefore: { read: "IPV6_GET", value: read },
      }));
    } catch (err) {
      if (!(err instanceof GateRefusedError)) throw err;
      stop(`the gate refused the job (${err.reason}): ${err.message}`);
      return { exitCode, file: null, body: null };
    }
    sent = built.body;
    const job = await finished;
    jobState = job.state;
    jobError = job.error;
    phase.state = job.state;
    print(`job ${job.id}: ${job.state}${job.error ? ` - ${job.error}` : ""}`);
    if (job.state !== "done") stop("the job did not finish as done; writes are stopped");
    else {
      await gate.settled();
      phase.heldMs = rel();
      phase.neverClosed = phase.closedAfterMs === null;
      if (phase.closedAfterMs !== null && phase.reopenedAfterMs === null) {
        stop(`the control port closed and did not reopen within ${limits.postWriteLockoutMs} ms`);
      }
      try {
        // Existing link only: never a fresh login just for diagnostics.
        readBack = await inner.read("IPV6_GET", { existingLinkOnly: true });
        ipv4.after = ipv4Of(await inner.read("INTERNET_GET", { existingLinkOnly: true }));
        ipv4.changed = JSON.stringify(ipv4.before) !== JSON.stringify(ipv4.after);
        print(`IPv4 after the write ${ipv4.changed ? "CHANGED (re-dial?)" : "unchanged"}`);
      } catch {
        print("could not re-read after the settle (session gone); not recorded");
      }
    }
  } finally {
    // Always let go of the Deco's one admin session.
    await session.close();
  }

  // IPv6 addresses (EUI-64 embeds MACs) are redacted before anything is stored.
  const summary = redactor.redact({
    startedAt,
    link: deps.link,
    firmware,
    kind,
    sent,
    jobState,
    jobError,
    readBack,
    ipv4,
    timing: phase,
  });
  const dir = deps.outDir ?? join("data", "ipv6-writeback");
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${new Date(startedAt).toISOString().replace(/[:.]/g, "-")}.json`);
  writeFileSync(file, `${JSON.stringify(summary, null, 2)}\n`);
  if (exitCode !== 0) print(RUNBOOK);
  else {
    const secs = (ms: number | null) => (ms === null ? "n/a" : `${(ms / 1000).toFixed(1)} s`);
    print(
      `- [ethernet] IPV6_SET ${kind} write-back: read after ACK ${secs(phase.readAfterAckMs)} ` +
        `(${phase.readAfterAckSameLink ? "same link" : "after reconnect"}); control port ` +
        `${phase.neverClosed ? `never closed within ${secs(phase.heldMs)} (provisional)` : `closed after ${secs(phase.closedAfterMs)}, reopened after ${secs(phase.reopenedAfterMs)}`}`,
    );
  }
  print(`results: ${file}`);
  print("session released");
  return { exitCode, file, body: sent };
}

async function main(): Promise<void> {
  const args = process.argv;
  const arg = (name: string) => {
    const at = args.indexOf(name);
    return at === -1 ? undefined : args[at + 1];
  };
  const dryRun = args.includes("--dry-run");
  const from = arg("--from");
  if (from !== undefined) {
    if (!dryRun) {
      console.log("--from is for an offline --dry-run only. Refusing to run.");
      process.exitCode = 2;
      return;
    }
    process.exitCode = dryRunFromFile(from, (l) => console.log(redact(l))).exitCode;
    return;
  }
  loadDotEnv();
  const env = parseEnv();
  registerSecrets(env);
  if (env.DECO_MODE !== "live") {
    console.log("live:ipv6-writeback talks to the real Deco: set DECO_MODE=live. Refusing to run.");
    process.exitCode = 2;
    return;
  }
  const db = openDb(env.DATA_DIR, env.MIGRATIONS_DIR, dbFileFor("live"));
  try {
    const { exitCode } = await runIpv6Writeback({
      env,
      db,
      yes: args.includes("--yes"),
      confirm: arg("--confirm"),
      dryRun,
      link: arg("--link"),
      outDir: join(env.DATA_DIR, "ipv6-writeback"),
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
