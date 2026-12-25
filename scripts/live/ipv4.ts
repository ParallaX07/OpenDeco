// live:ipv4 -- ONE real IPv4 Internet Settings write per run, built by the same code
// the panel's IPv4 screen uses (features/wan: loadIpv4, planSettings, pingBody,
// saveIpv4), so a run proves the UI's bodies. Body source: docs/protocol/wan.md
// section 1.5-1.6 (app-derived, never run on any Deco).
//
//   vp run live:ipv4 --step <step> --link ethernet --confirm wan [--yes] [--dry-run]
//     --step ping-writeback    {wan:{enable_ping:<current>}}               (nothing should change)
//     --step ping-flip         {wan:{enable_ping:<not current>}}
//     --step ping-restore      the value before the last ping-flip (from data/ipv4-verify/)
//     --step pppoe-writeback   the app's PPPoE body with the current values, no credentials
//     --step dns-manual --dns1 <ip> [--dns2 <ip>]   Manual DNS (needs auto DNS on)
//     --step dns-auto          back to Auto DNS (only when Manual DNS is still live)
//   Run the steps in this order, one run each, each with a go-ahead.
//   pppoe-writeback comes before both DNS steps: on a PPPoE line they send the same
//   PPPoE body (without user_info), so the first send of that account-risk body must be
//   the pure write-back. On a PPPoE line the DNS steps refuse until a done
//   pppoe-writeback record exists. Answer "revert" to dns-manual to put Auto DNS back;
//   dns-auto is only for when you kept Manual DNS, and its answer is revert as well.
//
//   needs DECO_MODE=live, DECO_HOST, DECO_EMAIL, DECO_PASSWORD; close the Deco app
//   first; the panel host on Ethernet; someone at home; no panel server running.
//
// Safety: IPV4_SET is disruptive, guarded and `inferred`. This script sends nothing
// unless IPV4_SET is in ENABLED_GUARDED, which needs the maintainer's written approval
// (docs/safety.md); without it a real run does not even log in (only --dry-run
// logs in, and only to read). It goes through the write gate: snapshot,
// typed word, rollback watch with the connectivity check and the PPPoE account check,
// send, wait out the lock (no probe faster than limits.lockedPortProbeGapMs), verify,
// audit. After the step it prints what changed and asks Keep or Revert; no answer
// lets the gate's timer revert. One login attempt, never retried; the session is
// released at the end. The PPPoE password is never read into a body, printed or saved:
// only a hash of INTERNET_GET `user_info` is compared, in memory.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline/promises";
import { pathToFileURL } from "node:url";
import {
  ipv4ReadSchema,
  type Ipv4SaveRequest,
  type Ipv4Settings,
} from "../../src/shared/schemas/ipv4.ts";
import { closeDb, dbFileFor, openDb, type Db } from "../../src/server/db/client.ts";
import { ENABLED_GUARDED } from "../../src/server/deco/denylist.ts";
import { getPath } from "../../src/server/gate/verify.ts";
import { createLivePort } from "../../src/server/deco/port.ts";
import { EXPECTED_FIRMWARE, getEntry } from "../../src/server/deco/registry.ts";
import {
  DecoSession,
  sessionConfigFromEnv,
  type SessionDeps,
} from "../../src/server/deco/session.ts";
import { loadDotEnv, parseEnv, type Env } from "../../src/server/env.ts";
import {
  isIpv4,
  runConnectivityCheck,
  type Probe,
} from "../../src/server/features/connectivity/connectivity.ts";
import { createSystemProbe } from "../../src/server/features/connectivity/probe.ts";
import { createReads, ReadsUnavailableError } from "../../src/server/features/reads.ts";
import { loadIpv4, saveIpv4 } from "../../src/server/features/wan/ipv4.ts";
import { pingBody, planSettings } from "../../src/server/features/wan/body.ts";
import { createGate } from "../../src/server/gate/jobs.ts";
import { createLockout } from "../../src/server/gate/lockout.ts";
import { policyRepo } from "../../src/server/gate/policy.ts";
import { changedKeys, pppoeDigest, unnamedSettings } from "../../src/server/gate/pppoeCheck.ts";
import { redact, registerSecrets } from "../../src/server/log.ts";
import { loginLockRepo } from "../../src/server/repos/loginLockRepo.ts";
import { Redactor } from "../fixtures/redact.ts";
import { LOCK_MESSAGE } from "./snapshot.ts";
import { claimLiveDb, liveDbRefusal, panelServerProbe } from "./lib/preflight.ts";
import { forwardSigint, onInterrupt, settleRun, stopAfterSend } from "./lib/stop.ts";
import { keepOrRevert } from "./lib/watch.ts";
import { ipv4Down } from "./lib/ipv4State.ts";

export const STEPS = [
  "ping-writeback",
  "ping-flip",
  "ping-restore",
  "pppoe-writeback",
  "dns-manual",
  "dns-auto",
] as const;
export type Step = (typeof STEPS)[number];

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => v !== null && typeof v === "object" && !Array.isArray(v);

export const RUNBOOK =
  "The IPv4 write did not finish cleanly. The panel stops writes if any was sent. Check Deco app -> Internet Connection -> " +
  "Internet Settings and set it back there; if the PPPoE account is lost, re-enter the username and " +
  "password in the app. Don't retry the write.";

export type Ipv4Deps = {
  env: Env;
  // Tests: whether a panel server is running (default: its port on this host answers).
  panelRunning?: () => Promise<boolean>;
  // The LIVE database (dbFileFor("live")); tests pass a temp one.
  db: Db;
  step?: string;
  dns1?: string;
  dns2?: string;
  makeSession?: () => DecoSession;
  // Skips the typed-word prompt only. The word itself (--confirm) is always required.
  yes?: boolean;
  confirm?: string;
  dryRun?: boolean;
  // Required for a real write: --link ethernet.
  link?: string;
  // Answers a question; `signal` aborts it once the gate has decided on its own.
  ask?: (question: string, signal?: AbortSignal) => Promise<string>;
  outDir?: string;
  now?: () => number;
  print?: (line: string) => void;
  // The connectivity check's probes (ping and DNS from this host). Tests inject one.
  probe?: Probe;
  // Tests only: the guarded opcodes treated as enabled, instead of ENABLED_GUARDED.
  enabledGuarded?: ReadonlySet<number>;
};

export type Ipv4Result = { exitCode: number; file: string | null; bodies: unknown[] };

// What a read says about the line, with the PPPoE password nowhere in it.
const lineOf = (ipv4: unknown, internet: unknown) => {
  const v4 = isObj(internet) && isObj(internet.ipv4) ? internet.ipv4 : {};
  const info = isObj(v4.ip_info) ? v4.ip_info : {};
  const wan = isObj(ipv4) && isObj(ipv4.wan) ? ipv4.wan : {};
  const user = isObj(wan.user_info) ? wan.user_info : {};
  return {
    dial_status: v4.dial_status,
    inet_status: v4.inet_status,
    public_ip: info.ip,
    username: user.username,
    dial_type: wan.dial_type,
    enable_ping: wan.enable_ping,
    enable_auto_dns: wan.enable_auto_dns,
    dns1: isObj(wan.ip_info) ? wan.ip_info.dns1 : undefined,
    dns2: isObj(wan.ip_info) ? wan.ip_info.dns2 : undefined,
  };
};

// Drops every credential key before anything is printed or saved.
function withoutSecrets(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(withoutSecrets);
  if (!isObj(v)) return v;
  return Object.fromEntries(
    Object.entries(v)
      .filter(([k]) => !/pass(word|wd)?|secret|token/i.test(k))
      .map(([k, x]) => [k, withoutSecrets(x)]),
  );
}

// The IPv6 settings an IPv4 write must leave alone.
const IPV6_KEYS = [
  "enable_ipv6",
  "wan.dial_type",
  "wan.enable_share_ipv4",
  "wan.get_addr_type",
  "wan.enable_prefix_delegation",
  "wan.enable_auto_dns",
  "lan.assigned_type",
];

type Snap = { ipv4: unknown; ipv6: unknown; internet: unknown };

export async function runIpv4(deps: Ipv4Deps): Promise<Ipv4Result> {
  const redactor = new Redactor();
  const print = (line: string) => (deps.print ?? console.log)(redact(line));
  const printJson = (v: unknown) => print(JSON.stringify(redactor.redact(withoutSecrets(v))));
  const now = deps.now ?? Date.now;
  const outDir = deps.outDir ?? join("data", "ipv4-verify");
  const refuse = (why: string): Ipv4Result => {
    print(`Refusing to run: ${why}`);
    return { exitCode: 2, file: null, bodies: [] };
  };

  const step = deps.step as Step | undefined;
  if (!step || !STEPS.includes(step)) return refuse(`pass --step ${STEPS.join("|")}.`);
  if (step === "dns-manual") {
    if (!deps.dns1 || !isIpv4(deps.dns1)) return refuse("--step dns-manual needs --dns1 <IPv4>.");
    if (deps.dns2 !== undefined && !isIpv4(deps.dns2))
      return refuse("--dns2 is not an IPv4 address.");
  } else if (deps.dns1 !== undefined || deps.dns2 !== undefined) {
    return refuse("--dns1 and --dns2 belong to --step dns-manual only.");
  }
  if (deps.env.DECO_MODE !== "live") return refuse("set DECO_MODE=live.");
  const entry = getEntry("IPV4_SET");
  if (!entry) return refuse("IPV4_SET is not in the registry.");
  if (!deps.dryRun) {
    if (!deps.confirm) {
      return refuse(
        `pass --confirm <word> (the registry word of IPV4_SET: "${entry.confirmWord}").`,
      );
    }
    if (deps.link !== "ethernet") {
      return refuse("pass --link ethernet: this disruptive write is never run over Wi-Fi.");
    }
    // The gate, the port and the session each check this again; nothing here lifts it.
    if (!(deps.enabledGuarded ?? ENABLED_GUARDED).has(entry.opcode)) {
      return refuse(
        "IPV4_SET is not in ENABLED_GUARDED (src/server/deco/denylist.ts); that needs the maintainer's written approval. Nothing was sent.",
      );
    }
  }
  const stopped = policyRepo.stopped(deps.db);
  if (stopped) return refuse(`writes are stopped (job ${stopped.jobId}: ${stopped.reason}).`);
  if (loginLockRepo.get(deps.db).locked) return refuse("logins are locked; see the runbook.");
  // Another run's jobs are never resumed here, and one writer at a time.
  const busy = await liveDbRefusal(deps.db, deps.panelRunning ?? panelServerProbe(deps.env));
  if (busy) return refuse(busy);

  // ping-restore needs what the last ping-flip started from.
  let restoreTo: boolean | undefined;
  if (step === "ping-restore") {
    restoreTo = lastFlipFrom(outDir);
    if (restoreTo === undefined) {
      return refuse(`no finished ping-flip record in ${outDir}; run --step ping-flip first.`);
    }
  }

  const session =
    deps.makeSession?.() ??
    new DecoSession({
      db: deps.db,
      config: sessionConfigFromEnv(deps.env),
      enabledGuarded: deps.enabledGuarded,
    } satisfies SessionDeps);
  const inner = createLivePort(session, deps.enabledGuarded);
  const reads = createReads({ port: inner, session: { status: () => session.status() }, now });
  const lockout = createLockout();
  const probe = deps.probe ?? createSystemProbe();
  const gate = createGate({
    db: deps.db,
    mode: "live",
    port: inner,
    session,
    lockout,
    enabledAreas: ["wan"],
    allowUnverified: true,
    enabledGuarded: deps.enabledGuarded,
    holdFullWhenNeverClosed: true,
    connectivityCheck: (opts) =>
      runConnectivityCheck({
        // Not while the post-write lock runs; a new login only for the gate's one
        // guarded retry after a revert.
        readInternet: async () => {
          if (lockout.locked()) throw new Error("the Deco is locked after the write");
          return inner.read("INTERNET_GET", { existingLinkOnly: !opts?.freshLogin });
        },
        probe,
      }),
  });

  const startedAt = now();
  let exitCode = 0;
  let firmware: string | null = null;
  let bodies: unknown[] = [];
  let before: (Snap & { digest: string }) | null = null;
  let after: (Snap & { digest: string }) | null = null;
  let jobRecord: Obj | null = null;
  let decision: string | null = null;
  let ignorePingBefore: boolean | null = null;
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
  const nothingSent = (why: string): Ipv4Result => {
    stop(`${why}; nothing sent`);
    return { exitCode: 1, file: null, bodies: [] };
  };
  const snap = async (): Promise<Snap & { digest: string }> => {
    const ipv4 = await inner.read("IPV4_GET");
    const internet = await inner.read("INTERNET_GET");
    const ipv6 = await inner.read("IPV6_GET");
    // The hash lives in memory for the comparison only; it is never saved or printed.
    return { ipv4, ipv6, internet, digest: pppoeDigest(internet) };
  };
  const show = (label: string, s: Snap) => {
    print(`${label}:`);
    printJson(lineOf(s.ipv4, s.internet));
  };

  try {
    try {
      before = await snap();
    } catch (err) {
      if (session.status().state === "login_locked") {
        print(LOCK_MESSAGE);
        stop("the Deco rejected the login");
      } else {
        stop(
          `could not read the Deco: ${err instanceof ReadsUnavailableError ? err.message : redact(err)}`,
        );
      }
      return { exitCode, file: null, bodies: [] };
    }
    firmware = session.status().firmware;
    if (firmware !== EXPECTED_FIRMWARE) {
      return nothingSent(
        `the Deco's firmware is ${firmware ?? "unknown"}, not the verified ${EXPECTED_FIRMWARE}`,
      );
    }
    show("Before", before);
    print("IPV4_GET before (addresses redacted):");
    printJson(before.ipv4);

    // The panel's own view of the read: the same settings and version the screen uses.
    const view = await loadIpv4(reads);
    const read = ipv4ReadSchema.parse(before.ipv4);
    ignorePingBefore = view.ignorePing;
    const here = view.settings;
    let req: Ipv4SaveRequest;
    const base = { version: view.version, confirm: deps.confirm ?? "" };
    const asSettings = (s: NonNullable<typeof here>, over: Partial<Ipv4Settings> = {}) =>
      ({ ...s, password: "", ...over }) satisfies Ipv4Settings;

    if (step === "ping-writeback" || step === "ping-flip" || step === "ping-restore") {
      if (view.ignorePing === null)
        return nothingSent("the Deco did not report Ignore Ping from WAN");
      const target =
        step === "ping-writeback"
          ? view.ignorePing
          : step === "ping-flip"
            ? !view.ignorePing
            : restoreTo!;
      if (step === "ping-restore" && target === view.ignorePing) {
        return nothingSent("Ignore Ping from WAN already has the value before the flip");
      }
      req = { kind: "ping", ignorePing: target, ...base };
    } else {
      if (!here) return nothingSent(`the settings cannot be shown (${view.settingsNote})`);
      if (step === "dns-manual") {
        if (here.connectionType === "pppoe" && !hasDone(outDir, "pppoe-writeback")) {
          return nothingSent(
            "on a PPPoE line run --step pppoe-writeback first: the DNS steps send the same body",
          );
        }
        if (here.connectionType === "static_ip" || !here.autoDns) {
          return nothingSent("Manual DNS needs a dynamic or PPPoE line with Auto DNS on");
        }
        req = {
          kind: "settings",
          settings: asSettings(here, {
            autoDns: false,
            dns1: deps.dns1!,
            dns2: deps.dns2 ?? "",
          }),
          ...base,
        };
      } else if (step === "dns-auto") {
        if (here.connectionType === "pppoe" && !hasDone(outDir, "pppoe-writeback")) {
          return nothingSent(
            "on a PPPoE line run --step pppoe-writeback first: the DNS steps send the same body",
          );
        }
        if (here.connectionType === "static_ip" || here.autoDns) {
          return nothingSent("Auto DNS needs a dynamic or PPPoE line with Manual DNS on");
        }
        req = {
          kind: "settings",
          settings: asSettings(here, { autoDns: true, dns1: "", dns2: "" }),
          ...base,
        };
      } else {
        if (here.connectionType !== "pppoe") {
          return nothingSent(`this step needs a PPPoE line (this one is ${here.connectionType})`);
        }
        req = { kind: "settings", settings: asSettings(here), ...base };
      }
    }

    // The body that will be sent, from the same builders saveIpv4 uses.
    if (req.kind === "ping") bodies = [pingBody(req.ignorePing)];
    else {
      const plan = planSettings(req.settings, read, { writeBack: true });
      if (!plan.ok) return nothingSent(`the settings cannot be turned into a body (${plan.why})`);
      bodies = [plan.body];
    }
    print(`step ${step}: 1 request (addresses redacted):`);
    for (const b of bodies) printJson(b);
    if (deps.dryRun) {
      print("dry run: nothing was written");
      // The finally below closes the session before this returns.
      print("session released");
      return { exitCode: 0, file: null, bodies };
    }

    print("IPV4_SET is disruptive: expect a possible re-dial. Before you type the word:");
    print("  - the panel host is on Ethernet; you are at home; no panel server is running");
    print("  - the Deco app is closed during the run, but ready on a phone as the fallback");
    const ask =
      deps.ask ??
      (async (q: string, signal?: AbortSignal) => {
        const rl = createInterface({ input: process.stdin, output: process.stdout });
        forwardSigint(rl);
        try {
          return await rl.question(q, { signal });
        } finally {
          rl.close();
        }
      });
    if (!deps.yes) {
      if ((await ask("Type the --confirm word to send this: ")).trim() !== deps.confirm) {
        stop("not confirmed; nothing sent");
        return { exitCode: 2, file: null, bodies };
      }
    }

    // The watch on the IPV4_SET job: Keep / Revert (or `force`: revert at once), then
    // check the revert really finished and the line is up.
    const watch = async (force: boolean) => {
      const d = await keepOrRevert({
        db: deps.db,
        gate,
        jobId: jobRecord!.id as number,
        print,
        ask,
        readInternet: () => inner.read("INTERNET_GET"),
        forceRevert: force,
      });
      decision = d.state;
      jobRecord = { ...jobRecord, rollbackState: d.state, rollbackReason: d.reason };
      print(`rollback state: ${String(d.state)}`);
      if (d.problem) stop(d.problem);
      if (d.state === "reverted" && !force) {
        try {
          const back = await snap();
          show("After revert", back);
          jobRecord = { ...jobRecord, afterRevert: lineOf(back.ipv4, back.internet) };
        } catch (err) {
          stop(`the reads after the revert failed (${redact(err)}); check the Deco by hand`);
        }
      }
    };

    // The same call the panel's POST /api/ipv4/save makes (plus the write-back flag).
    const started = await saveIpv4({ reads, gate }, req, { writeBack: true });
    if (!started.ok) {
      stop(`refused (${started.reason ?? started.kind}): ${started.error}`);
      return { exitCode, file: null, bodies };
    }
    if (started.warning) print(`WARNING: ${started.warning}`);
    const finished = await started.finished;
    const job = finished[0]!;
    print(`job ${job.id}: ${job.state}${job.error ? ` - ${job.error}` : ""}`);
    jobRecord = { id: job.id, state: job.state, error: job.error };
    if (job.state !== "done") {
      stop("the job did not finish as done");
      return finish();
    }

    // Waits out the post-write lock (probes no faster than the gap in limits.ts).
    await gate.settled();
    try {
      after = await snap();
    } catch (err) {
      stop(`the reads after the step failed (${redact(err)}); check the Deco by hand`);
      // The change cannot be judged, so it is undone now: leaving would strand the
      // pending revert (its timer is unref'd and a held stop would block it).
      await watch(true);
      return finish();
    }
    show("After", after);
    const accountSame = after.digest === before.digest;
    const a = lineOf(after.ipv4, after.internet);
    const b = lineOf(before.ipv4, before.internet);
    print(
      `dial_status ${String(b.dial_status)} -> ${String(a.dial_status)}; inet_status ${String(b.inet_status)} -> ${String(a.inet_status)}; ` +
        `public IP ${b.public_ip === a.public_ip ? "unchanged" : "CHANGED (re-dial?)"}; ` +
        `PPPoE account ${accountSame ? "unchanged" : "CHANGED"}`,
    );
    if (!accountSame) stop("the stored PPPoE account changed");
    // Only the keys the body named may change (IPV4_GET minus the ISP-assigned
    // wan.ip_info; the IPv6 settings an IPv4 write must never touch).
    const body = (bodies[0] as { params?: unknown }).params;
    const unexpected = [
      ...changedKeys(unnamedSettings(before.ipv4, body), unnamedSettings(after.ipv4, body)).map(
        (k) => `IPV4_GET ${k}`,
      ),
      ...IPV6_KEYS.filter(
        (k) => JSON.stringify(getPath(before!.ipv6, k)) !== JSON.stringify(getPath(after!.ipv6, k)),
      ).map((k) => `IPV6_GET ${k}`),
    ];
    for (const k of unexpected) {
      print(`UNEXPECTED CHANGE: ${k} (the body did not name it)`);
    }
    if (unexpected.length > 0) {
      stop(`${unexpected.length} setting(s) the body did not name changed; answer revert`);
    }
    if (a.dial_status !== "connected" || a.inet_status !== "online") {
      stop(ipv4Down("after the step", a));
    }

    // Keep or Revert. The gate's timer reverts if nobody answers.
    await watch(false);
    return finish();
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

  // Writes the redacted record. Internet reads keep the username and statuses only.
  function finish(): Ipv4Result {
    const saved = (s: (Snap & { digest: string }) | null) =>
      s && {
        line: lineOf(s.ipv4, s.internet),
        IPV4_GET: s.ipv4,
        IPV6_GET: s.ipv6,
        INTERNET_GET: s.internet,
      };
    const summary = redactor.redact(
      withoutSecrets({
        startedAt,
        step,
        link: deps.link,
        firmware,
        bodies,
        job: jobRecord,
        decision,
        ignorePingBefore,
        // Only whether it matched: the hash itself is never kept.
        pppoeAccountUnchanged: before && after ? before.digest === after.digest : null,
        before: saved(before),
        after: saved(after),
      }),
    );
    mkdirSync(outDir, { recursive: true });
    const file = join(outDir, `${new Date(startedAt).toISOString().replace(/[:.]/g, "-")}.json`);
    writeFileSync(file, `${JSON.stringify(summary, null, 2)}\n`);
    if (exitCode !== 0) print(RUNBOOK);
    print(`results: ${file}`);
    print("session released");
    return { exitCode, file, bodies };
  }
}

// Whether a finished (job done) record of `step` is in `dir`.
function hasDone(dir: string, step: string): boolean {
  try {
    return readdirSync(dir)
      .filter((f) => f.endsWith(".json"))
      .some((f) => {
        const rec = JSON.parse(readFileSync(join(dir, f), "utf8")) as Obj;
        return rec.step === step && isObj(rec.job) && rec.job.state === "done";
      });
  } catch {
    return false;
  }
}

// The Ignore Ping value the newest finished ping-flip started from, if any.
function lastFlipFrom(dir: string): boolean | undefined {
  let files: string[];
  try {
    files = readdirSync(dir)
      .filter((f) => f.endsWith(".json"))
      .sort()
      .reverse();
  } catch {
    return undefined;
  }
  for (const f of files) {
    try {
      const rec = JSON.parse(readFileSync(join(dir, f), "utf8")) as Obj;
      if (rec.step === "ping-flip" && isObj(rec.job) && rec.job.state === "done") {
        return typeof rec.ignorePingBefore === "boolean" ? rec.ignorePingBefore : undefined;
      }
    } catch {
      // not a record
    }
  }
  return undefined;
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
    console.log("live:ipv4 talks to the real Deco: set DECO_MODE=live. Refusing to run.");
    process.exitCode = 2;
    return;
  }
  claimLiveDb(env);
  const db = openDb(env.DATA_DIR, env.MIGRATIONS_DIR, dbFileFor("live"));
  try {
    const { exitCode } = await runIpv4({
      env,
      db,
      step: arg("--step"),
      dns1: arg("--dns1"),
      dns2: arg("--dns2"),
      yes: args.includes("--yes"),
      confirm: arg("--confirm"),
      dryRun: args.includes("--dry-run"),
      link: arg("--link"),
      outDir: join(env.DATA_DIR, "ipv4-verify"),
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
