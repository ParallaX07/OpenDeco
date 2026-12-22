// live:more -- first live runs of the Monthly Report switch, QoS bandwidth and High Priority,
// one step per run, each sent by the same feature actions the panel's routes call. Body sources:
// docs/protocol/report.md and docs/protocol/qos.md.
//
//   vp run live:more -- --step <step> --link ethernet                   (dry run)
//   vp run live:more -- --step <step> --link ethernet --confirm <step>  (sends)
//
//   report-writeback | report-off | report-on   (off may stop recording and, unknown, might drop
//       past months; report-on only undoes this script's report-off). Only the month list is
//       printed: the report holds names and MACs, and no copy of it is saved.
//   qos-set --down <Mbps> --up <Mbps>   (rates with QoS off; the Deco then remembers that a
//       bandwidth is set, which cannot be undone)
//   qos-writeback --down <Mbps> --up <Mbps>   (sends back what the Deco holds: the rates name
//       what the user confirmed, and any other value on the Deco is refused)
//   qos-rates --down <Mbps> --up <Mbps>   (new rates with QoS left on, only from the rates the
//       last kept qos-writeback confirmed; a revert or no answer puts those back)
//   qos-on | qos-off   (qos-off only after this script's qos-on)
//   priority-on --mac-hash <h> | priority-off --mac-hash <h>   (1 hour; a dry run of priority-on
//       without --mac-hash lists the connected devices with their hashes; needs QoS on). Pick a
//       device that was never renamed. Always run priority-off afterwards, within an hour: the
//       unit of remain_time is unconfirmed, so never count on it running out.
//
// Every write to BANDWIDTH_SET is watched: answer keep or revert, no answer reverts. Except
// qos-off: nothing turns QoS back on by itself, so with no answer it stays off and writes stop. A change is refused unless the setting reads as
// docs/capabilities.md last recorded it. A rejected login is never retried (a dropped link can
// cause a second login); a run that stops after
// sending sets the gate's writes-stopped flag.

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline/promises";
import { pathToFileURL } from "node:url";
import { macKey } from "../../src/shared/mac.ts";
import { bandwidthIsSet, bandwidthReadSchema, QOS_CONFIRM } from "../../src/shared/schemas/qos.ts";
import { reportReadSchema, reportSettingReadSchema } from "../../src/shared/schemas/report.ts";
import { clientListResultSchema } from "../../src/shared/schemas/routerReads.ts";
import { closeDb, dbFileFor, openDb, type Db } from "../../src/server/db/client.ts";
import { createLivePort, type WriteBody } from "../../src/server/deco/port.ts";
import { DecoSession, sessionConfigFromEnv } from "../../src/server/deco/session.ts";
import { loadDotEnv, parseEnv, type Env } from "../../src/server/env.ts";
import { buildPriority } from "../../src/server/features/clients/body.ts";
import { localHostIdentity } from "../../src/server/features/clients/guard.ts";
import { setPriority } from "../../src/server/features/clients/settings.ts";
import type { Probe } from "../../src/server/features/connectivity/connectivity.ts";
import { createSystemProbe } from "../../src/server/features/connectivity/probe.ts";
import { decodeText } from "../../src/server/features/decode.ts";
import type { Started } from "../../src/server/features/ipv6/ipv6.ts";
import { buildBandwidth, setBandwidth } from "../../src/server/features/qos/qos.ts";
import { createReads } from "../../src/server/features/reads.ts";
import { setReportEnabled } from "../../src/server/features/report/report.ts";
import { createGate } from "../../src/server/gate/jobs.ts";
import { createLockout } from "../../src/server/gate/lockout.ts";
import { policyRepo } from "../../src/server/gate/policy.ts";
import { redact, registerSecrets } from "../../src/server/log.ts";
import { limits } from "../../src/server/limits.ts";
import { loginLockRepo } from "../../src/server/repos/loginLockRepo.ts";
import { maskMac } from "./clients-verify.ts";
import { recordedSwitch } from "./lan.ts";
import { liveDbRefusal, panelServerProbe } from "./lib/preflight.ts";
import { isRec, openRecord, readRecords, writeRecord, type Rec } from "./lib/records.ts";
import { forwardSigint, onInterrupt, settleRun, stopAfterSend } from "./lib/stop.ts";
import { keepOrRevert, liveConnectivityCheck } from "./lib/watch.ts";
import { wiredRouteProblem } from "./wifi-verify.ts";

export const STEPS = [
  "report-writeback",
  "report-off",
  "report-on",
  "qos-writeback",
  "qos-rates",
  "qos-set",
  "qos-on",
  "qos-off",
  "priority-on",
  "priority-off",
] as const;
export type Step = (typeof STEPS)[number];

// The step a restore undoes.
const UNDOES: Partial<Record<Step, Step>> = {
  "report-on": "report-off",
  "qos-off": "qos-on",
  "priority-off": "priority-on",
};
const ROWS = { report: "Monthly Report", qos: "QoS" } as const;
// ceiling: one hour, so a priority left behind by a broken run expires by itself.
const PRIORITY_SECONDS = 3600;
// Read-back jitter allowed when a countdown is judged.
const SLACK_S = 10;

// ceiling: one sample; enough to tell seconds from minutes, not to prove either.
export function countdownVerdict(first: number, second: number, elapsedS: number): string {
  const drop = first - second;
  if (elapsedS >= 3 * SLACK_S && Math.abs(drop - elapsedS) <= SLACK_S) {
    return "it counts down in seconds";
  }
  return "it does NOT count down in seconds as expected";
}

const NO_REQUESTER = { requesterIp: undefined };

export const macHash = (mac: string) =>
  createHash("sha256").update(macKey(mac)).digest("hex").slice(0, 12);

type Ask = (question: string, signal?: AbortSignal) => Promise<string>;
export type MoreDeps = {
  env: Env;
  db: Db; // the LIVE database; tests pass a temp one
  step?: string;
  confirm?: string;
  link?: string;
  down?: string;
  up?: string;
  macHash?: string;
  outDir?: string;
  capsFile?: string;
  print?: (line: string) => void;
  now?: () => number;
  panelRunning?: () => Promise<boolean>;
  checkLink?: (host: string | undefined) => Promise<string | null>;
  makeSession?: () => DecoSession;
  hostMacs?: () => string[];
  probe?: Probe;
  ask?: Ask;
};
export type MoreResult = { exitCode: number; sent: boolean; body: WriteBody | null };

export async function runMore(deps: MoreDeps): Promise<MoreResult> {
  const print = (line: string) => (deps.print ?? console.log)(redact(line));
  const now = deps.now ?? Date.now;
  const refuse = (why: string): MoreResult => {
    print(`Refusing to run: ${why}`);
    return { exitCode: 2, sent: false, body: null };
  };
  const step = deps.step as Step | undefined;
  if (!step || !STEPS.includes(step)) return refuse(`pass --step ${STEPS.join("|")}.`);
  if (deps.env.DECO_MODE !== "live") return refuse("set DECO_MODE=live.");
  if (deps.confirm !== undefined && deps.confirm !== step) {
    return refuse(`--confirm must name this step: --confirm ${step}.`);
  }
  const send = deps.confirm === step;
  const down = Number(deps.down);
  const up = Number(deps.up);
  const ratesGiven = ["qos-set", "qos-writeback", "qos-rates"].includes(step);
  if (ratesGiven && !(down >= 1 && down <= 1000 && up >= 1 && up <= 1000)) {
    return refuse("pass --down <Mbps> --up <Mbps>, each 1 to 1000.");
  }
  const area = step.split("-")[0] as "report" | "qos" | "priority";
  if (area === "priority" && send && !deps.macHash) return refuse("pass --mac-hash <hash>.");
  if (send) {
    if (deps.link !== "ethernet") return refuse("pass --link ethernet.");
    const route = await (deps.checkLink ?? wiredRouteProblem)(deps.env.DECO_HOST);
    if (route) return refuse(`--link ethernet is not true: ${route}.`);
  }
  const stopped = policyRepo.stopped(deps.db);
  if (stopped) return refuse(`writes are stopped (job ${stopped.jobId}: ${stopped.reason}).`);
  if (loginLockRepo.get(deps.db).locked) return refuse("logins are locked; see the runbook.");
  const busy = await liveDbRefusal(deps.db, deps.panelRunning ?? panelServerProbe(deps.env));
  if (busy) return refuse(busy);

  const dir = deps.outDir ?? join("data", "more-verify");
  const change = UNDOES[step];
  const open = change
    ? openRecord(
        readRecords(dir),
        change,
        step,
        (r) =>
          ["done", "sent"].includes(String((r.job as Rec | undefined)?.state)) &&
          (area !== "priority" ||
            (r.macHash === deps.macHash &&
              now() - Number(r.startedAt) <= limits.livePriorityUndoMaxAgeMs)),
      )
    : undefined;
  if (change && !open) {
    return refuse(`no run of ${change} is left to undo: this script only restores what it set.`);
  }

  const session =
    deps.makeSession?.() ??
    new DecoSession({ db: deps.db, config: sessionConfigFromEnv(deps.env) });
  const inner = createLivePort(session);
  const reads = createReads({ port: inner, session: { status: () => session.status() }, now });
  const lockout = createLockout();
  const gate = createGate({
    db: deps.db,
    mode: "live",
    port: inner,
    session,
    lockout,
    enabledAreas: ["report", "qos", "clients"],
    hostMacs: deps.hostMacs ?? (() => [...localHostIdentity().macs]),
    allowUnverified: true, // scripts/live only
    // Not for QoS: a full lock outlasts sessionIdleReleaseMs, and the check that Keep needs
    // only reads on a live link (jobs 120 and 122 timed out on that).
    holdFullWhenNeverClosed: area !== "qos",
    connectivityCheck: liveConnectivityCheck(inner, lockout, deps.probe ?? createSystemProbe()),
  });
  const ask: Ask =
    deps.ask ??
    (async (q, signal) => {
      const rl = createInterface({ input: process.stdin, output: process.stdout });
      forwardSigint(rl);
      try {
        return await rl.question(q, { signal });
      } finally {
        rl.close();
      }
    });

  let exitCode = 0;
  let sent = false;
  let body: WriteBody | null = null;
  const haltIfSent = stopAfterSend(deps.db, now, () => gate.createdIds());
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
    const halted = haltIfSent(why);
    if (halted) print(halted);
  };
  // The bandwidth as read before the send: what a revert must leave.
  let held: Rec = {};
  const qosDeps = { reads, gate, verifiedShapes: true };
  // The Deco must still hold the rates the last qos-set run left, else they are the user's.
  const ourRates = (b: { upstream_bandwidth: number; downstream_bandwidth: number }) => {
    const rates = readRecords(dir).findLast((r) => r.step === "qos-set")?.rates as Rec | undefined;
    return rates?.up === b.upstream_bandwidth && rates.down === b.downstream_bandwidth;
  };

  // What the step would send, or why it may not. Null: only a list was printed.
  async function plan(
    caps: string,
  ): Promise<{ body: WriteBody; run: () => Promise<Started> } | string | null> {
    const asRecorded = (row: string, current: boolean) => {
      const recorded = recordedSwitch(caps, row);
      if (recorded === undefined) return `docs/capabilities.md has no "${row}" row`;
      return current === recorded
        ? null
        : `it reads ${current ? "on" : "off"} but docs/capabilities.md recorded ${recorded ? "on" : "off"}: ` +
            "the user may have changed it; ask why before changing it";
    };
    if (area === "report") {
      const { enable } = reportSettingReadSchema.parse(await inner.read("MONTHLY_REPORT_MGR_GET"));
      await printMonths("before");
      if (step === "report-on") {
        if (enable) return "Monthly Report already reads on: someone changed it";
      } else {
        const why = asRecorded(ROWS.report, enable);
        if (why) return why;
        if (step === "report-off" && !enable) return "it is already off";
      }
      const next = step === "report-writeback" ? enable : step === "report-on";
      return {
        body: { operation: "set", params: { enable: next } },
        run: () =>
          setReportEnabled(qosDeps, { enable: next }, { writeBack: step === "report-writeback" }),
      };
    }
    const bandwidth = bandwidthReadSchema.parse(await inner.read("BANDWIDTH_GET"));
    print(`bandwidth now: ${JSON.stringify(bandwidth)}`);
    held = bandwidth;
    if (area === "qos") {
      if (step === "qos-off") {
        if (!bandwidth.enable) return "QoS already reads off: someone changed it";
      } else {
        const why = asRecorded(ROWS.qos, bandwidth.enable);
        if (why) return why;
        if (step === "qos-writeback") {
          const { enable, upstream_bandwidth, downstream_bandwidth } = bandwidth;
          const same = upstream_bandwidth === up * 1024 && downstream_bandwidth === down * 1024;
          if (!bandwidthIsSet(bandwidth) || !same) {
            return "the Deco's rates are not the ones given: ask the user before changing anything";
          }
          return {
            body: buildBandwidth(bandwidth, {
              enable,
              up: upstream_bandwidth,
              down: downstream_bandwidth,
            }),
            run: () => setBandwidth(qosDeps, { enable, confirm: QOS_CONFIRM }, { writeBack: true }),
          };
        }
        if (step === "qos-rates") {
          const last = readRecords(dir).findLast((r) => r.step === "qos-writeback");
          const rates = last?.rates as Rec | undefined;
          if (
            (last?.job as Rec | undefined)?.state !== "done" ||
            !bandwidth.enable ||
            !bandwidthIsSet(bandwidth) ||
            rates?.up !== bandwidth.upstream_bandwidth ||
            rates.down !== bandwidth.downstream_bandwidth
          ) {
            return "the Deco does not hold what the last kept qos-writeback confirmed: run that first";
          }
          return {
            body: buildBandwidth(bandwidth, {
              enable: true,
              up: Math.round(up * 1024),
              down: Math.round(down * 1024),
            }),
            run: () =>
              setBandwidth(qosDeps, {
                enable: true,
                downMbps: down,
                upMbps: up,
                confirm: QOS_CONFIRM,
              }),
          };
        }
        if (bandwidth.enable) return "QoS is already on";
      }
      if ((step !== "qos-set" || bandwidthIsSet(bandwidth)) && !ourRates(bandwidth)) {
        return "the Deco's rates are not the ones qos-set left: ask the user before changing anything";
      }
      if (step === "qos-set") {
        const req = { enable: false, downMbps: down, upMbps: up, confirm: QOS_CONFIRM };
        return {
          body: buildBandwidth(bandwidth, {
            enable: false,
            up: Math.round(up * 1024),
            down: Math.round(down * 1024),
          }),
          run: () => setBandwidth(qosDeps, req),
        };
      }
      if (!bandwidthIsSet(bandwidth)) return "no bandwidth is set: run qos-set first";
      const enable = step === "qos-on";
      return {
        body: buildBandwidth(bandwidth, {
          enable,
          up: bandwidth.upstream_bandwidth,
          down: bandwidth.downstream_bandwidth,
        }),
        run: () => setBandwidth(qosDeps, { enable, confirm: QOS_CONFIRM }),
      };
    }
    const list = clientListResultSchema.parse(await inner.read("CLIENT_LIST_GET")).client_list;
    if (step === "priority-on")
      print("use a device that was never renamed (the Deco does not say)");
    if (!deps.macHash) {
      print("connected devices (--mac-hash, masked MAC, name, priority):");
      for (const c of list.filter((x) => x.online === true)) {
        print(
          `  ${macHash(c.mac)} ${maskMac(c.mac)} ${decodeText(c.name)} ${c.enable_priority === true ? "on" : "off"}`,
        );
      }
      return null;
    }
    const entry = list.find((c) => macHash(c.mac) === deps.macHash);
    if (!entry) return "no device has that --mac-hash";
    const on = step === "priority-on";
    if (on && entry.user_set_name_type === true) {
      return "it was renamed (user_set_name_type): use a device that was never renamed";
    }
    if (on && entry.enable_priority !== false) return "it already has priority (or none reported)";
    if (!on && entry.enable_priority !== true) return "its priority already reads off";
    if (!on) {
      // Still the countdown this script started, not one the user set since.
      const then = Number(open!.remain ?? PRIORITY_SECONDS);
      const age = (now() - Number(open!.startedAt)) / 1000;
      const left = entry.remain_time ?? -1;
      if (!(left > 0 && left <= then && left >= then - age - SLACK_S)) {
        return `its priority time (${left}) is not the one priority-on left: the user may have changed it`;
      }
    }
    if (on && !(bandwidth.enable && bandwidthIsSet(bandwidth))) {
      return "QoS is off or has no bandwidth: run qos-set and qos-on first";
    }
    const seconds = on ? PRIORITY_SECONDS : null;
    const shown = buildPriority(entry, on, seconds ?? -1);
    (shown.params.client_list as Rec[])[0]!.mac = maskMac(entry.mac);
    return {
      body: shown,
      run: () =>
        setPriority({ reads, gate, db: deps.db, verifiedShapes: true }, NO_REQUESTER, {
          mac: entry.mac,
          seconds: seconds as 3600 | null,
        }),
    };
  }

  // Totals and entry counts only: the report holds client names and MACs.
  async function printMonths(when: string) {
    try {
      const months = reportReadSchema.parse(await inner.read("MONTHLY_REPORT_GET"));
      print(`months held ${when}: ${months.length}`);
      for (const m of months) {
        const flow = m.calculate_daily_flow;
        const seen = m.calculat_daily_clients;
        print(
          `  ${m.year}-${String(m.month).padStart(2, "0")}: total flow ${flow?.total_flow ?? "none"} (unit unconfirmed), ` +
            `days ${flow?.flow_count_list?.length ?? 0}, client-count days ${seen?.client_count_list?.length ?? 0}, ` +
            `clients ${flow?.client_flow_list?.length ?? 0}, new clients ${seen?.new_client_list?.length ?? 0}`,
        );
      }
    } catch (err) {
      // The error of a parse names fields and values: never printed.
      print(`months held ${when}: not readable (${err instanceof Error ? err.name : "error"})`);
    }
  }

  try {
    const run = async () => {
      const caps = readFileSync(
        deps.capsFile ?? join(import.meta.dirname, "../../docs/capabilities.md"),
        "utf8",
      );
      const planned = await plan(caps);
      if (planned === null) return;
      if (typeof planned === "string") return stop(`${planned}; nothing sent`);
      body = planned.body;
      print(`step ${step}, 1 write:`);
      print(`  ${JSON.stringify(body)}`);
      if (!send) return print(`dry run: nothing was written (send with --confirm ${step})`);

      const started = await planned.run();
      if (!started.ok) return stop(`refused (${started.reason ?? started.kind}): ${started.error}`);
      sent = true;
      const startedAt = now();
      const extra: Rec = { ...(deps.macHash && { macHash: deps.macHash }) };
      const record = (job: Rec) => writeRecord(dir, startedAt, step, { ...extra, job });
      const watchedOwn = step === "qos-writeback" || step === "qos-rates";
      if (step === "qos-set" || step === "qos-writeback") {
        const p = planned.body.params;
        extra.rates = { up: p.upstream_bandwidth, down: p.downstream_bandwidth };
      }
      record({ id: started.jobId, state: "sent" }); // before waiting: a crash keeps the undo
      const [job] = await started.finished;
      let state: string = job!.state;
      print(`job ${job!.id}: ${state}${job!.error ? ` - ${job!.error}` : ""}`);
      if (area === "qos" && job!.state === "done") {
        const d = await keepOrRevert({
          db: deps.db,
          gate,
          jobId: job!.id,
          ask,
          ...(step === "qos-off" && {
            noAnswer: "no answer keeps QoS off and stops writes (revert turns it back on)",
          }),
          print,
          readInternet: () => inner.read("INTERNET_GET"),
        });
        print(`rollback state: ${String(d.state)}${d.reason ? ` (${d.reason})` : ""}`);
        if (d.reverted || d.state === "reverted" || d.state === "expired") state = "reverted";
        if (d.problem) stop(d.problem);
        // The user's own setting: anything but Keep or a typed Revert is looked at first.
        else if (watchedOwn && d.state !== "kept" && d.reason !== "user") {
          stop("the change was not kept: check QoS in the Deco app");
        }
      }
      print(`record: ${record({ id: job!.id, state })}`);
      if (job!.state !== "done") return stop("the job did not finish as done");
      await gate.settled();
      if (area === "report") await printMonths("after");
      else if (area === "qos") {
        const after = await inner.read("BANDWIDTH_GET");
        print(`bandwidth after: ${JSON.stringify(isRec(after) ? after : null)}`);
        if (watchedOwn) {
          const want: Rec = state === "reverted" ? held : planned.body.params;
          const same = (["enable", "upstream_bandwidth", "downstream_bandwidth"] as const).every(
            (k) => isRec(after) && after[k] === want[k],
          );
          if (!same) return stop("QoS does not read as it should: check it in the Deco app");
        }
        if (step === "qos-set") {
          // What the Deco holds now (a revert may have put older rates back).
          const b = bandwidthReadSchema.parse(after);
          extra.rates = { up: b.upstream_bandwidth, down: b.downstream_bandwidth };
          record({ id: job!.id, state });
        }
      } else {
        const read = async () =>
          clientListResultSchema
            .parse(await inner.read("CLIENT_LIST_GET"))
            .client_list.find((x) => macHash(x.mac) === deps.macHash);
        const c = await read();
        print(`priority after: ${String(c?.enable_priority)}, remain_time ${c?.remain_time}`);
        if (step !== "priority-on") return;
        const first = now();
        print(`reading it again in ${Math.round(limits.livePriorityRecheckMs / 1000)} s...`);
        await new Promise((r) => setTimeout(r, limits.livePriorityRecheckMs));
        const again = await read();
        const elapsed = Math.round((now() - first) / 1000);
        print(
          `remain_time ${c?.remain_time}, then ${again?.remain_time} after ${elapsed} s: ` +
            countdownVerdict(c?.remain_time ?? 0, again?.remain_time ?? 0, elapsed),
        );
        extra.remain = again?.remain_time;
        record({ id: job!.id, state });
        print(
          `now run priority-off --mac-hash ${deps.macHash} (within an hour; do not wait for it to run out)`,
        );
      }
    };
    await run().catch((err: unknown) =>
      // A client or report parse error can quote names: only its kind is printed.
      stop(err instanceof Error && err.name === "ZodError" ? "a read did not parse" : redact(err)),
    );
  } finally {
    await settleRun({ gate, halt: haltIfSent, print });
    await session.close();
    offInterrupt();
    const halted = haltIfSent.flush();
    if (halted) print(halted);
  }
  print("session released");
  return { exitCode, sent, body };
}

async function main(): Promise<void> {
  const arg = (name: string) => {
    const at = process.argv.indexOf(name);
    return at === -1 ? undefined : process.argv[at + 1];
  };
  loadDotEnv();
  const env = parseEnv();
  registerSecrets(env);
  if (env.DECO_MODE !== "live") {
    console.log("live:more talks to the real Deco: set DECO_MODE=live. Refusing to run.");
    process.exitCode = 2;
    return;
  }
  const db = openDb(env.DATA_DIR, env.MIGRATIONS_DIR, dbFileFor("live"));
  try {
    const { exitCode } = await runMore({
      env,
      db,
      step: arg("--step"),
      confirm: arg("--confirm"),
      link: arg("--link"),
      down: arg("--down"),
      up: arg("--up"),
      macHash: arg("--mac-hash"),
      outDir: join(env.DATA_DIR, "more-verify"),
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
