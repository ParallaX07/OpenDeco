// live:wifi-extras -- first live runs of the newer Wi-Fi bodies (guest Allow Local Access and
// bandwidth limit, IoT Network, ECO Mode, Wi-Fi Schedule, WPS), one step per run, each sent by
// the same feature actions the panel's routes call. Body sources: docs/protocol/wifi.md
// ("Additions 2026-12-22") and docs/protocol/eco.md.
//
//   vp run live:wifi-extras -- --step <step> --link ethernet                   (dry run)
//   vp run live:wifi-extras -- --step <step> --link ethernet --confirm <step>  (sends)
//
//   limit-writeback | limit-on | limit-restore
//   access-writeback | access-on | access-restore   (on lets guests reach the LAN; access-on is
//       refused unless the Guest Network is off on both bands)
//   iot-writeback | iot-on | iot-restore   iot-on first sets a test name and a random password
//       made in the run (never printed or logged; the gate's own snapshot before the second
//       write holds it), then turns 2.4 GHz on. iot-restore puts back the whole iot object of
//       both bands from the snapshot taken before iot-on, in SQLite.
//   eco-writeback | eco-on | eco-restore   (2.4 GHz only, clients drop 15-30 s). eco-writeback
//       sends has_set_eco_mode true where the Deco reads false: not an exact write-back.
//   schedule-enable --begin HH:MM --end HH:MM | schedule-disable   (keeps 2.4 GHz on; its
//       write-back is live:wifi-verify --step schedule. The M4 has no clock read, so the gate
//       refuses the enable there.)
//   wps-start | wps-start-stop [--device main|satellite]   (the gate refuses until the user
//       approves WPS_SET; nothing here enables it). wps-start-stop sends the stop in the same
//       run once the gate's hold ends (about 25 s while the port stays open). If the port shuts,
//       the stop can come too late and the 120 s window then ends by itself. There is no
//       separate stop step: a second run would start after the window.
//
//   needs DECO_MODE=live, DECO_HOST, DECO_EMAIL, DECO_PASSWORD; close the Deco app first; the
//   panel host on Ethernet and wired to the main Deco; no panel server running.
//
// Every step but schedule-disable (the way back on) is refused unless the main network's band
// switches read as data/router-state.md records them; every step STOPS if either differs after
// a write.
//
// Order per setting: write-back, change, restore, each with its own go-ahead. A write-back or a
// change is refused unless the setting reads as data/router-state.md last recorded it (the user
// may have changed it). A restore only undoes what this script's own change step set, to the
// values it recorded then.
//
// Safety: every write goes through the write gate (snapshot, send, lockout, read-back, audit);
// a run that stops after sending sets the gate's writes-stopped flag. One login, never retried.
// Passwords are masked in everything printed and never written to a record.

import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { deviceListResultSchema } from "../../src/shared/schemas/deviceList.ts";
import {
  ECO_CONFIRM,
  SCHEDULE_CONFIRM,
  WIFI_BANDS,
  WPS_CONFIRM,
  wirelessReadSchema,
  type WirelessRead,
} from "../../src/shared/schemas/wifi.ts";
import { closeDb, dbFileFor, openDb, type Db } from "../../src/server/db/client.ts";
import { createLivePort, type WriteBody } from "../../src/server/deco/port.ts";
import { DecoSession, sessionConfigFromEnv } from "../../src/server/deco/session.ts";
import { loadDotEnv, parseEnv, type Env } from "../../src/server/env.ts";
import { localHostIdentity } from "../../src/server/features/clients/guard.ts";
import { createReads } from "../../src/server/features/reads.ts";
import {
  buildGuestLimitBody,
  buildIotBody,
  buildLocalAccessBody,
  buildScheduleBody,
} from "../../src/server/features/wifi/body.ts";
import { buildEcoBody, saveEco } from "../../src/server/features/wifi/eco.ts";
import {
  saveExtra,
  saveGuestLimit,
  saveIot,
  saveLocalAccess,
  saveSchedule,
  type Deps,
} from "../../src/server/features/wifi/wifi.ts";
import { buildWpsBody, saveWps } from "../../src/server/features/wifi/wps.ts";
import type { Started } from "../../src/server/features/ipv6/ipv6.ts";
import { createGate } from "../../src/server/gate/jobs.ts";
import { createLockout } from "../../src/server/gate/lockout.ts";
import {
  checkWirelessState,
  hostSwitches,
  wirelessUndoParams,
} from "../../src/server/gate/wirelessBody.ts";
import { limits } from "../../src/server/limits.ts";
import { snapshotsRepo } from "../../src/server/repos/snapshotsRepo.ts";
import { writeJobsRepo } from "../../src/server/repos/writeJobsRepo.ts";
import { policyRepo } from "../../src/server/gate/policy.ts";
import { redact, registerSecrets, registerSecretValue } from "../../src/server/log.ts";
import { loginLockRepo } from "../../src/server/repos/loginLockRepo.ts";
import { recordedSwitch } from "./lan.ts";
import { readRouterState } from "./lib/routerState.ts";
import { claimLiveDb, liveDbRefusal, panelServerProbe } from "./lib/preflight.ts";
import { isRec, openRecord, readRecords, writeRecord, type Rec } from "./lib/records.ts";
import { onInterrupt, settleRun, stopAfterSend } from "./lib/stop.ts";
import { maskBody, wiredRouteProblem } from "./wifi-verify.ts";

const ROWS = {
  limit: "Guest bandwidth limit",
  access: "Guest local access",
  iot: "IoT Network",
  eco: "ECO Mode",
  schedule: "Wi-Fi Schedule",
} as const;
type Setting = keyof typeof ROWS | "wps";

// One main band may be off by the owner's choice.
const MAIN_ROWS = { band2_4: "Main network 2.4 GHz", band5_1: "Main network 5 GHz" } as const;

export const IOT_TEST_SSID = "DecoPanel-IoT-test";

export const STEPS = [
  "limit-writeback",
  "limit-on",
  "limit-restore",
  "access-writeback",
  "access-on",
  "access-restore",
  "iot-writeback",
  "iot-on",
  "iot-restore",
  "eco-writeback",
  "eco-on",
  "eco-restore",
  "schedule-enable",
  "schedule-disable",
  "wps-start",
  "wps-start-stop",
] as const;
export type Step = (typeof STEPS)[number];
type Action = "writeback" | "change" | "restore" | "wps";

const settingOf = (step: Step) => step.split("-")[0] as Setting;
function actionOf(step: Step): Action {
  const [setting, verb] = step.split("-");
  if (setting === "wps") return "wps";
  if (verb === "writeback") return "writeback";
  return verb === "restore" || verb === "disable" ? "restore" : "change";
}
// The step that made the change a restore undoes.
const changeStep = (s: Setting): Step =>
  s === "schedule" ? "schedule-enable" : (`${s}-on` as Step);
const restoreStep = (s: Setting): Step =>
  s === "schedule" ? "schedule-disable" : (`${s}-restore` as Step);

const LIMIT_TEST = { downstreamMbps: 50, upstreamMbps: 20 };

const READS = {
  limit: "WIRELESS_GET",
  access: "WIRELESS_GET",
  iot: "WIRELESS_GET",
  eco: "ECO_MODE_SETTINGS_GET",
  schedule: "WIFI_SCHEDULE_SETTINGS_GET",
  wps: "WPS_GET",
} as const;

export type ExtrasDeps = {
  env: Env;
  db: Db; // the LIVE database; tests pass a temp one
  step?: string;
  confirm?: string;
  link?: string;
  begin?: string;
  end?: string;
  device?: string;
  outDir?: string;
  stateFile?: string;
  print?: (line: string) => void;
  now?: () => number;
  panelRunning?: () => Promise<boolean>;
  checkLink?: (host: string | undefined) => Promise<string | null>;
  makeSession?: () => DecoSession;
  hostMacs?: () => string[];
  // Tests only (the fake Deco): the CLI never sets it, so WPS_SET stays off.
  enabledGuarded?: ReadonlySet<number>;
};
export type ExtrasResult = { exitCode: number; sent: boolean; body: WriteBody | null };

type Send = (deps: Deps) => Promise<Started>;
// `sends`: the step's writes in order, each waited for; `bodies`: what a dry run shows.
type Plan = { bodies: WriteBody[]; before: Rec; sends: Send[] };

const bool = (v: unknown) => (typeof v === "boolean" ? v : undefined);
const minutes = (hhmm: string | undefined) => {
  const m = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(hhmm ?? "");
  return m ? Number(m[1]) * 60 + Number(m[2]) : undefined;
};

// Whether the setting is on now; undefined when it cannot be told (both bands must agree).
function currentState(setting: Setting, read: unknown): boolean | undefined {
  if (setting === "eco" || setting === "schedule") {
    return isRec(read) ? bool(read.enable) : undefined;
  }
  const w = wirelessReadSchema.safeParse(read);
  if (!w.success) return undefined;
  const bands = WIFI_BANDS.map((b) => w.data[b] as Record<string, any> | undefined);
  if (setting === "iot") {
    const on = bands.map((b) => bool(b?.iot?.enable));
    return on.includes(undefined) ? undefined : on.includes(true);
  }
  const values = bands.map((b) =>
    setting === "limit"
      ? bool(b?.guest?.bandwidth_limit?.enable)
      : bool(b?.guest?.host_isolation) === undefined
        ? undefined
        : !b?.guest?.host_isolation,
  );
  return values[0] === values[1] ? values[0] : undefined;
}

// The limit each band holds, in Kbps: what a restore writes back exactly.
function limitsOf(read: WirelessRead): Rec {
  return Object.fromEntries(
    WIFI_BANDS.map((b) => [b, (read[b]?.guest as Rec | undefined)?.bandwidth_limit]),
  );
}
function withLimits(read: WirelessRead, before: Rec): WirelessRead {
  const out = structuredClone(read);
  for (const b of WIFI_BANDS) {
    const guest = out[b]?.guest as Rec | undefined;
    if (guest && isRec(before[b])) guest.bandwidth_limit = before[b];
  }
  return out;
}

type Ctx = {
  deps: ExtrasDeps;
  restore: Rec | undefined;
  devices: unknown;
  print: (line: string) => void;
};

function planWps(step: Step, read: unknown, ctx: Ctx): Plan | string {
  const role = ctx.deps.device === "satellite" ? "slave" : "master";
  const list = deviceListResultSchema.safeParse(ctx.devices);
  const found = list.success ? list.data.device_list.filter((d) => d.role === role) : [];
  if (found.length !== 1) return `the Deco list does not hold exactly one Deco with role ${role}`;
  ctx.print(`target: the Deco with role ${role} (${role === "master" ? "main" : "satellite"})`);
  const req = (action: "start" | "stop") => ({
    deviceId: found[0]!.device_id ?? "",
    action,
    confirm: WPS_CONFIRM,
  });
  const actions = step === "wps-start" ? (["start"] as const) : (["start", "stop"] as const);
  const bodies = actions.map((a) => buildWpsBody(req(a), read));
  if (bodies.some((b) => !b)) return "that Deco is not in the WPS list";
  return {
    bodies: bodies as WriteBody[],
    before: {},
    sends: actions.map((a) => (d: Deps) => saveWps(d, req(a))),
  };
}

const BOTH_IOT = { band2_4: { iot: {} }, band5_1: { iot: {} } };

function planIot(action: Action, w: WirelessRead, ctx: Ctx): Plan | string {
  if (action === "writeback") {
    // Off sends both bands as read with enable false: the exact write-back of an IoT that is off.
    const req = { enabled: currentState("iot", w) ?? false };
    return one(buildIotBody(req, w), (d) => saveIot(d, req));
  }
  if (action === "change") {
    // The way back first: what iot-restore will send must be a body the gate accepts.
    const back = checkWirelessState(wirelessUndoParams(BOTH_IOT, w), w);
    if (!back.ok) return `iot-restore could not put the current IoT Network back (${back.why})`;
    const text = { ssid: IOT_TEST_SSID, password: randomBytes(24).toString("base64url") };
    registerSecretValue(text.password);
    const named = buildIotBody(text, w);
    const on = buildIotBody({ enabled: true, ...text }, w);
    if (!named.ok) return named.why;
    if (!on.ok) return on.why;
    return {
      bodies: [named.body, on.body],
      before: {},
      // The name and password go in while enable stays false; then 2.4 GHz only.
      sends: [(d) => saveIot(d, text), (d) => saveIot(d, { enabled: true })],
    };
  }
  const job = writeJobsRepo.get(ctx.deps.db, Number(ctx.restore!.jobId));
  const ids = JSON.parse(job?.snapshotIdsJson ?? "[]") as number[];
  const snap = ids
    .map((id) => snapshotsRepo.get(ctx.deps.db, id))
    .find((s) => s?.name === "WIRELESS_GET");
  if (!snap) return "the snapshot from before iot-on is gone: put the IoT Network back in the app";
  const params = wirelessUndoParams(BOTH_IOT, snap.json);
  const build = () => ({ ok: true as const, body: { operation: "set" as const, params } });
  return one(build(), (d) => saveExtra(d, build));
}

const one = (
  built: { ok: true; body: WriteBody } | { ok: false; why: string },
  send: Send,
  before: Rec = {},
): Plan | string => (built.ok ? { bodies: [built.body], before, sends: [send] } : built.why);

function plan(step: Step, read: unknown, ctx: Ctx): Plan | string {
  const setting = settingOf(step);
  const action = actionOf(step);
  const on = action === "change";

  if (setting === "wps") return planWps(step, read, ctx);
  if (setting === "eco") {
    const power = (isRec(read) && isRec(read.power_mode) ? read.power_mode : {}) as Rec;
    if (action === "change" && (power.type !== "low_power" || power.schedule_mode !== "all_day")) {
      // Only `enable` may change, so eco-restore gives back exactly what was there.
      return "ECO Mode's power_mode is not low_power all_day as recorded; ask the user before changing it";
    }
    const req = {
      enabled: action === "writeback" ? (currentState("eco", read) ?? false) : on,
      scheduleMode: power.schedule_mode === "custom" ? ("custom" as const) : ("all_day" as const),
      timeBegin: Number(power.time_begin),
      timeEnd: Number(power.time_end),
      confirm: ECO_CONFIRM,
    };
    const body = buildEcoBody(req, read);
    return body
      ? { bodies: [body], before: { power_mode: power }, sends: [(d) => saveEco(d, req)] }
      : "the Deco did not report ECO Mode";
  }
  if (setting === "schedule") {
    const begin = minutes(ctx.deps.begin);
    const end = minutes(ctx.deps.end);
    if (on && (begin === undefined || end === undefined)) return "pass --begin HH:MM --end HH:MM";
    const req = {
      enabled: on,
      timeBegin: begin ?? 0,
      timeEnd: end ?? 0,
      keep24GhzOn: true,
      confirm: SCHEDULE_CONFIRM,
    };
    return one(buildScheduleBody(req, read), (d) => saveSchedule(d, req));
  }

  const parsed = wirelessReadSchema.safeParse(read);
  if (!parsed.success) return "WIRELESS_GET did not parse";
  const w = parsed.data;
  if (setting === "iot") return planIot(action, w, ctx);
  const current = currentState(setting, read) ?? false;
  const value = action === "writeback" ? current : on;
  if (setting === "access") {
    if (on && WIFI_BANDS.some((b) => w[b]?.guest?.enable !== false)) {
      return "the Guest Network is not off on both bands: guests on it would reach the LAN at once";
    }
    const req = { localAccess: value, ...(value ? { acknowledged: true } : {}) };
    return one(buildLocalAccessBody(value, w), (d) => saveLocalAccess(d, req));
  }
  if (action === "restore") {
    // The recorded Kbps go back exactly (102400 is not a whole number of Mbps).
    const build = (r: WirelessRead) =>
      buildGuestLimitBody({ enabled: false }, withLimits(r, ctx.restore!.before as Rec));
    return one(build(w), (d) => saveExtra(d, build));
  }
  const req = { enabled: value, ...(on ? LIMIT_TEST : {}) };
  return one(buildGuestLimitBody(req, w), (d) => saveGuestLimit(d, req), limitsOf(w));
}

// Still ours to undo: the IoT Network carries the test name (on, or left off by a failed
// second write); every other setting is still on.
function stillOurs(setting: Setting, read: unknown, current: boolean): boolean {
  if (setting !== "iot") return current;
  const w = wirelessReadSchema.safeParse(read);
  const name = Buffer.from(IOT_TEST_SSID).toString("base64");
  return (
    w.success &&
    WIFI_BANDS.every((b) => (w.data[b] as { iot?: Rec } | undefined)?.iot?.ssid === name)
  );
}

export async function runWifiExtras(deps: ExtrasDeps): Promise<ExtrasResult> {
  const print = (line: string) => (deps.print ?? console.log)(redact(line));
  const now = deps.now ?? Date.now;
  const refuse = (why: string): ExtrasResult => {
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

  const setting = settingOf(step);
  const action = actionOf(step);
  const dir = deps.outDir ?? join("data", "wifi-extras");
  const open =
    setting === "wps"
      ? undefined
      : openRecord(readRecords(dir), changeStep(setting), restoreStep(setting));
  const restore = action === "restore" ? open : undefined;
  if (action === "restore" && !restore) {
    return refuse(
      `no run of ${changeStep(setting)} is left to undo: this script only restores what it set.`,
    );
  }

  const session =
    deps.makeSession?.() ??
    new DecoSession({ db: deps.db, config: sessionConfigFromEnv(deps.env) });
  const port = createLivePort(session, deps.enabledGuarded);
  const reads = createReads({ port, session: { status: () => session.status() }, now });
  const gate = createGate({
    db: deps.db,
    mode: "live",
    port,
    session,
    lockout: createLockout(),
    enabledAreas: ["wifi", "eco", "wps"],
    hostMacs: deps.hostMacs ?? (() => [...localHostIdentity().macs]),
    allowUnverified: true, // scripts/live only
    // wps-start-stop must get its stop in while the 120 s window is open.
    holdFullWhenNeverClosed: step !== "wps-start-stop",
    ...(deps.enabledGuarded && { enabledGuarded: deps.enabledGuarded }),
  });

  const startedAt = now();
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

  try {
    const run = async () => {
      // Turning the schedule off needs no recorded state: it is how Wi-Fi comes back.
      const stateText = step === "schedule-disable" ? "" : readRouterState(deps.stateFile);
      const wireless = await port.read("WIRELESS_GET");
      const main = wirelessReadSchema.safeParse(wireless);
      for (const b of WIFI_BANDS) {
        const recorded = recordedSwitch(stateText, MAIN_ROWS[b]);
        const is = main.success ? main.data[b]?.host?.enable : undefined;
        // Turning the schedule off is never refused.
        if (step !== "schedule-disable" && (recorded === undefined || is !== recorded)) {
          return stop(
            `the main network's ${b} switch does not read as the "${MAIN_ROWS[b]}" row of ` +
              "data/router-state.md records it: ask the user; nothing sent",
          );
        }
      }
      const read = READS[setting] === "WIRELESS_GET" ? wireless : await port.read(READS[setting]);
      const current = setting === "wps" ? undefined : currentState(setting, read);
      if (setting !== "wps") {
        if (current === undefined) return stop(`could not tell the current state; nothing sent`);
        const recorded = recordedSwitch(stateText, ROWS[setting]);
        if (action === "restore") {
          if (!stillOurs(setting, read, current)) {
            return stop(
              `it no longer reads as ${changeStep(setting)} left it: someone changed it; nothing sent`,
            );
          }
        } else if (
          action === "change" &&
          setting === "iot" &&
          open &&
          stillOurs(setting, read, current)
        ) {
          // A second iot-on would record the test name as the one to put back.
          return stop("an earlier iot-on is not undone: run iot-restore; nothing sent");
        } else if (recorded === undefined) {
          return stop(`data/router-state.md has no "${ROWS[setting]}" row; nothing sent`);
        } else if (current !== recorded) {
          return stop(
            `it reads ${current ? "on" : "off"} but data/router-state.md recorded ${recorded ? "on" : "off"}: ` +
              "the user may have changed it; ask why before changing it; nothing sent",
          );
        } else if (action === "change" && current) {
          return stop("it is already on; nothing sent");
        }
      }
      const devices = setting === "wps" ? await port.read("DEVICE_LIST_GET") : undefined;
      const planned = plan(step, read, { deps, restore, devices, print });
      if (typeof planned === "string") return stop(`${planned}; nothing sent`);
      body = planned.bodies.at(-1)!;
      print(`step ${step}, ${planned.bodies.length} write(s) (passwords masked):`);
      for (const b of planned.bodies) print(`  ${JSON.stringify(maskBody(b))}`);
      if (!send) return print(`dry run: nothing was written (send with --confirm ${step})`);

      // The main network's switches must read the same after every write.
      const bandsMoved = async () => {
        await gate.settled();
        const look = async () => hostSwitches(wireless, await port.read("WIRELESS_GET"));
        let seen = await look();
        if (seen.changed.length + seen.missing.length > 0) {
          await new Promise((r) => setTimeout(r, limits.wifiReadbackSettleMs));
          seen = await look();
        }
        return [...seen.changed, ...seen.missing];
      };
      let first: number | undefined;
      for (const write of planned.sends) {
        const started = await write({ reads, gate });
        if (!started.ok)
          return stop(`refused (${started.reason ?? started.kind}): ${started.error}`);
        sent = true;
        first ??= started.jobId;
        // `jobId`: the step's first job, whose snapshot holds the state from before the step.
        const record = (job: Rec) =>
          writeRecord(dir, startedAt, step, { jobId: first, before: planned.before, job });
        record({ id: started.jobId, state: "sent" }); // before waiting: a crash keeps the undo
        const [job] = await started.finished;
        const file = record({ id: job!.id, state: job!.state });
        print(`job ${job!.id}: ${job!.state}${job!.error ? ` - ${job!.error}` : ""}`);
        print(`record: ${file}`);
        const moved = await bandsMoved();
        if (setting === "wps" && (moved.length > 0 || job!.state !== "done")) {
          print(
            "WPS may still be open for up to 120 s from the start: watch the client list for a new device",
          );
        }
        if (moved.length > 0) {
          return stop(
            `the main network's on/off differs or cannot be read on ${moved.join(", ")}: check it in the Deco app`,
          );
        }
        if (job!.state !== "done")
          return stop("the job did not finish as done; nothing more is sent");
      }
      print(`read after: ${JSON.stringify(maskBody(await port.read(READS[setting])))}`);
    };
    await run().catch((err: unknown) => stop(redact(err)));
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
    console.log("live:wifi-extras talks to the real Deco: set DECO_MODE=live. Refusing to run.");
    process.exitCode = 2;
    return;
  }
  claimLiveDb(env);
  const db = openDb(env.DATA_DIR, env.MIGRATIONS_DIR, dbFileFor("live"));
  try {
    const { exitCode } = await runWifiExtras({
      env,
      db,
      step: arg("--step"),
      confirm: arg("--confirm"),
      link: arg("--link"),
      begin: arg("--begin"),
      end: arg("--end"),
      device: arg("--device"),
      outDir: join(env.DATA_DIR, "wifi-extras"),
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
