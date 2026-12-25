// live:wifi-verify -- ONE step of the Wi-Fi live verification per run, built by
// the same code the panel's Wi-Fi routes use (features/wifi: body builders and
// the save* services), so a run proves the UI's bodies. Body source and order:
// docs/protocol/wifi.md "Safe test plan".
//
//   [WIFI_TEMP_PASSWORD=<temp password>] vp run live:wifi-verify --step <name> --link ethernet
//        [--yes] [--dry-run] [--confirm wifi|wifi-schedule] [--ssid <temp name>] [--band band2_4|band5_1]
//   The temporary password comes from the environment, never from argv.
//
// Steps, in order (each restores what it changed, in the same run):
//   guest-on        guest off -> on
//   guest-off       guest on -> off                         (the restore of guest-on)
//   guest-ssid      guest off: temp name, then the read name
//   guest-security  guest off: open <-> WPA2 (temp password), then back
//   guest-duration  guest off: 3600 (or 14400), then the read value
//   fast-roaming    write-back of the read value, flip, restore
//   beamforming     write-back of the read value, flip, restore
//   schedule        write-back of the read schedule (has_set_wifi_schedule true, as the panel sends) needs --confirm wifi-schedule
//   main-hide       Hide Network flipped, then restored                       needs --confirm wifi
//   main-text       name + password to --ssid/WIFI_TEMP_PASSWORD, then the read ones  needs --confirm wifi
//   band            --band off, then on (the other band must be on)           needs --confirm wifi
//
//   needs DECO_MODE=live, DECO_HOST, DECO_EMAIL, DECO_PASSWORD; close the Deco
//   app first; the panel host on Ethernet; the user at home; no panel server running.
//
// Safety: every write goes through the write gate (snapshot, send, verify the
// keys sent, audit) with allowUnverified, which only scripts/live/ may use. A
// WIRELESS_SET restarts the radios: Wi-Fi devices drop for 10-30 s. Without --yes
// only the plan and the exact bodies (passwords masked) are printed. Requests run
// in order and the run stops on the first failure, with no retry. Expect 1 + N
// logins (N = writes): the session releases itself while the lock is held and
// logs in again for the next read. Each login is a single attempt, never
// retried, and guarded by the persisted login lock (a rejection sets it).
// --link ethernet is checked: the route to the Deco must leave through a wired interface. After each
// write the control port is probed (never faster than limits.lockedPortProbeGapMs)
// and its closing and reopening are recorded. Run by hand
// only, and attended.

import { execFile } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { promisify } from "node:util";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type { z } from "zod";
import {
  GUEST_DURATIONS,
  SCHEDULE_CONFIRM,
  WIFI_BANDS,
  WIFI_CONFIRM,
  enabledRequestSchema,
  guestRequestSchema,
  mainRequestSchema,
  scheduleReadSchema,
  scheduleRequestSchema,
  wirelessReadSchema,
  enableReadSchema,
  type WifiBand,
  type WirelessRead,
} from "../../src/shared/schemas/wifi.ts";
import { closeDb, dbFileFor, openDb, type Db } from "../../src/server/db/client.ts";
import { createLivePort, type RouterPort, type WriteBody } from "../../src/server/deco/port.ts";
import { DecoSession, sessionConfigFromEnv } from "../../src/server/deco/session.ts";
import { loadDotEnv, parseEnv, type Env } from "../../src/server/env.ts";
import { decodeText } from "../../src/server/features/decode.ts";
import {
  buildGuestBody,
  buildMainBody,
  buildScheduleBody,
  type Built,
} from "../../src/server/features/wifi/body.ts";
import {
  saveBeamforming,
  saveFastRoaming,
  saveGuest,
  saveMain,
  saveSchedule,
} from "../../src/server/features/wifi/wifi.ts";
import type { Started } from "../../src/server/features/ipv6/ipv6.ts";
import { createReads } from "../../src/server/features/reads.ts";
import { createGate } from "../../src/server/gate/jobs.ts";
import { createLockout } from "../../src/server/gate/lockout.ts";
import { policyRepo } from "../../src/server/gate/policy.ts";
import { limits } from "../../src/server/limits.ts";
import { redact, registerSecrets } from "../../src/server/log.ts";
import { loginLockRepo } from "../../src/server/repos/loginLockRepo.ts";
import { LOCK_MESSAGE } from "./snapshot.ts";
import { claimLiveDb, liveDbRefusal, panelServerProbe } from "./lib/preflight.ts";
import { onInterrupt, settleRun, stopAfterSend } from "./lib/stop.ts";

export const STEPS = [
  "guest-on",
  "guest-off",
  "guest-ssid",
  "guest-security",
  "guest-duration",
  "fast-roaming",
  "beamforming",
  "schedule",
  "main-hide",
  "main-text",
  "band",
] as const;
export type Step = (typeof STEPS)[number];

// docs/safety.md, Recovery runbook.
export const RUNBOOK =
  "A setting looks wrong after a write: open the audit log in the panel (before/after values), " +
  "or set it back in the Deco app (Guest Network, Wi-Fi, Advanced). Don't retry the step; " +
  "the gate has stopped writes until you clear it.";

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => v !== null && typeof v === "object" && !Array.isArray(v);

// Passwords never reach the screen or the result file.
export function maskBody(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(maskBody);
  if (isObj(v)) {
    return Object.fromEntries(
      Object.entries(v).map(([k, x]) => [
        k,
        /pass/i.test(k) && typeof x === "string" && x !== "" ? "[masked]" : maskBody(x),
      ]),
    );
  }
  return v;
}

export type Reads = {
  wireless: unknown;
  fastRoaming?: unknown;
  beamforming?: unknown;
  schedule?: unknown;
};
export type StepOpts = { ssid?: string; password?: string; band?: string; confirm?: string };

export type PlannedRequest =
  | { kind: "guest"; label: string; req: z.infer<typeof guestRequestSchema>; body: WriteBody }
  | { kind: "main"; label: string; req: z.infer<typeof mainRequestSchema>; body: WriteBody }
  | {
      kind: "fast-roaming" | "beamforming";
      label: string;
      req: z.infer<typeof enabledRequestSchema>;
      body: WriteBody;
    }
  | {
      kind: "schedule";
      label: string;
      req: z.infer<typeof scheduleRequestSchema>;
      body: WriteBody;
    };
export type Plan = { ok: true; requests: PlannedRequest[] } | { ok: false; why: string };

// A read ssid/password the panel could not put back byte for byte: not strict
// base64, or not UTF-8 text that decodeText returns decoded.
const roundTrips = (v: unknown) => {
  if (v === undefined || v === "") return true;
  if (typeof v !== "string") return false;
  const bytes = Buffer.from(v, "base64");
  return (
    bytes.toString("base64") === v &&
    Buffer.from(bytes.toString("utf8")).equals(bytes) &&
    decodeText(v) === bytes.toString("utf8")
  );
};

// What a step needs to read first.
export const readsFor = (step: Step): (keyof Reads)[] =>
  step === "fast-roaming"
    ? ["fastRoaming"]
    : step === "beamforming"
      ? ["beamforming"]
      : step === "schedule"
        ? ["schedule"]
        : ["wireless"];

const word = (step: Step) =>
  step === "schedule"
    ? SCHEDULE_CONFIRM
    : step.startsWith("main-") || step === "band"
      ? WIFI_CONFIRM
      : undefined;
export const needsWord = (step: Step) => word(step) !== undefined;

// Pure: the requests a step sends, in order, each with its exact body (built by
// the panel's own builders from the read). Refuses a state that does not fit.
export function planStep(step: Step, reads: Reads, opts: StepOpts = {}): Plan {
  const no = (why: string): Plan => ({ ok: false, why });
  const confirm = opts.confirm ?? "";
  const out: PlannedRequest[] = [];
  const unwrap = (b: Built, label: string) => {
    if (!b.ok) throw new Error(`${label}: ${b.why}`);
    return b.body;
  };
  try {
    if (step === "fast-roaming" || step === "beamforming") {
      const cur = enableReadSchema.safeParse(
        step === "fast-roaming" ? reads.fastRoaming : reads.beamforming,
      );
      if (!cur.success) return no("the Deco did not report this setting");
      const v = cur.data.enable;
      for (const [label, enabled] of [
        ["write-back of the read value", v],
        ["flip", !v],
        ["restore", v],
      ] as const) {
        out.push({
          kind: step,
          label,
          req: enabledRequestSchema.parse({ enabled }),
          body: { operation: "set", params: { enable: enabled } },
        });
      }
      return { ok: true, requests: out };
    }

    if (step === "schedule") {
      const s = scheduleReadSchema.safeParse(reads.schedule);
      if (!s.success) return no("the Deco did not report the Wi-Fi schedule");
      const req = scheduleRequestSchema.safeParse({
        enabled: s.data.enable,
        timeBegin: s.data.time_begin,
        timeEnd: s.data.time_end,
        keep24GhzOn: s.data.enable_band2_4,
        confirm,
      });
      if (!req.success)
        return no(`the read schedule is not writable (${req.error.issues[0]?.message})`);
      out.push({
        kind: "schedule",
        label: "write-back of the read schedule (has_set_wifi_schedule true, as the panel sends)",
        req: req.data,
        body: unwrap(buildScheduleBody(req.data, reads.schedule), "schedule"),
      });
      return { ok: true, requests: out };
    }

    const parsed = wirelessReadSchema.safeParse(reads.wireless);
    if (!parsed.success) return no("WIRELESS_GET did not parse");
    const read: WirelessRead = parsed.data;
    const guest = (b: WifiBand) => read[b]?.guest;
    const host = (b: WifiBand) => read[b]?.host;
    // A restore sends the read value back as text the builders re-encode: refuse
    // unless that gives the very same base64 string (docs/protocol/wifi.md section 2).
    for (const b of WIFI_BANDS) {
      if (
        ![host(b)?.ssid, host(b)?.password, guest(b)?.ssid, guest(b)?.password].every(roundTrips)
      ) {
        return no(
          `a name or password read from ${b} does not round-trip through base64; nothing sent`,
        );
      }
    }

    if (step.startsWith("guest-")) {
      const enabled = WIFI_BANDS.map((b) => guest(b)?.enable);
      if (enabled.some((e) => typeof e !== "boolean") || new Set(enabled).size !== 1) {
        return no("the Guest Network is missing or its bands disagree");
      }
      const on = enabled[0] === true;
      const add = (label: string, raw: object) => {
        const req = guestRequestSchema.parse(raw);
        out.push({ kind: "guest", label, req, body: unwrap(buildGuestBody(req, read), label) });
      };
      if (step === "guest-on" || step === "guest-off") {
        if (step === "guest-on" && on) return no("the Guest Network is already on");
        if (step === "guest-off" && !on) return no("the Guest Network is already off");
        add(step === "guest-on" ? "turn on" : "turn off (restore)", {
          enabled: step === "guest-on",
        });
        return { ok: true, requests: out };
      }
      if (on) return no("turn the Guest Network off first: this step runs while it is off");
      const g = guest("band5_1")!;
      if (step === "guest-ssid") {
        const orig = decodeText(g.ssid);
        const temp = `${orig.slice(0, 26)}-test`;
        if (temp === orig) return no("the temporary name equals the current one");
        add("temporary name", { ssid: temp });
        add("restore the name", { ssid: orig });
      } else if (step === "guest-security") {
        const temp = opts.password ?? `Tmp-${randomBytes(6).toString("hex")}`;
        if (g.encryption_mode === "none") {
          add("open -> WPA2", { security: "wpa2", password: temp });
          add("restore: WPA2 -> open", { security: "none" });
        } else if (g.encryption_mode === "wpa2") {
          add("WPA2 -> open", { security: "none" });
          add("restore: open -> WPA2 with the read password", {
            security: "wpa2",
            password: decodeText(g.password),
          });
        } else return no(`the guest security "${String(g.encryption_mode)}" is not handled`);
      } else {
        const cur = Number(g.access_duration);
        if (!(GUEST_DURATIONS as readonly number[]).includes(cur)) {
          return no(`the read duration ${String(g.access_duration)} is not one the panel offers`);
        }
        add("duration", { durationSeconds: cur === 3600 ? 14400 : 3600 });
        add("restore the duration", { durationSeconds: cur });
      }
      return { ok: true, requests: out };
    }

    // main-hide, main-text, band: WIRELESS_SET host bodies.
    const add = (label: string, raw: object) => {
      const req = mainRequestSchema.parse({ ...raw, confirm });
      out.push({ kind: "main", label, req, body: unwrap(buildMainBody(req, read), label) });
    };
    if (WIFI_BANDS.some((b) => host(b)?.enable !== true) && step !== "band") {
      return no("a band is off: turn both bands on first");
    }
    if (step === "main-hide") {
      const hidden = host("band5_1")?.enable_hide_ssid;
      if (typeof hidden !== "boolean") return no("the Deco did not report Hide Network");
      add("flip Hide Network", { hidden: !hidden });
      add("restore Hide Network", { hidden });
    } else if (step === "main-text") {
      if (!opts.ssid || !opts.password)
        return no("pass --ssid and set WIFI_TEMP_PASSWORD (the temporary values)");
      const orig = {
        ssid: decodeText(host("band5_1")?.ssid),
        password: decodeText(host("band5_1")?.password),
      };
      if (opts.ssid === orig.ssid && opts.password === orig.password) {
        return no("the temporary values equal the current ones");
      }
      add("temporary name and password", { ssid: opts.ssid, password: opts.password });
      add("restore the name and password from the read", orig);
    } else {
      const band = opts.band as WifiBand | undefined;
      if (!band || !WIFI_BANDS.includes(band)) return no(`pass --band ${WIFI_BANDS.join("|")}`);
      const other = WIFI_BANDS.find((b) => b !== band)!;
      if (host(band)?.enable !== true) return no(`${band} is already off`);
      if (host(other)?.enable !== true) return no(`${other} is off: that would leave no band on`);
      add(`${band} off`, { band, bandEnabled: false });
      add(`${band} on (restore)`, { band, bandEnabled: true });
    }
    return { ok: true, requests: out };
  } catch (err) {
    return no(err instanceof Error ? err.message : "invalid request");
  }
}

export type VerifyDeps = {
  env: Env;
  // Tests: whether a panel server is running (default: its port on this host answers).
  panelRunning?: () => Promise<boolean>;
  // The LIVE database (dbFileFor("live")); tests pass a temp one.
  db: Db;
  step?: string;
  ssid?: string;
  password?: string;
  band?: string;
  confirm?: string;
  yes?: boolean;
  dryRun?: boolean;
  // Required for a real write: --link ethernet, and checked against the route to the Deco.
  link?: string;
  // Returns why the route to the Deco is not wired, or null. Default: ip route + /sys/class/net.
  checkLink?: (host: string | undefined) => Promise<string | null>;
  makeSession?: () => DecoSession;
  outDir?: string;
  now?: () => number;
  print?: (line: string) => void;
};

// Cheap check that the panel host reaches the Deco over a wired interface:
// `ip route get <host>` names the interface, and a wireless one has
// /sys/class/net/<if>/wireless (or phy80211). Linux only; anything else is refused.
export async function wiredRouteProblem(host: string | undefined): Promise<string | null> {
  if (!host) return "DECO_HOST is not set, so the route to the Deco cannot be checked";
  try {
    const { stdout } = await promisify(execFile)("ip", ["-o", "route", "get", host]);
    const dev = /\bdev (\S+)/.exec(stdout)?.[1];
    if (!dev) return "could not read the interface of the route to the Deco";
    const wireless = ["wireless", "phy80211"].some((n) => existsSync(`/sys/class/net/${dev}/${n}`));
    return wireless ? `the route to the Deco leaves through ${dev}, a wireless interface` : null;
  } catch {
    return "could not run `ip route get` to check the link";
  }
}

export type PortTiming = {
  closedAfterMs: number | null;
  reopenedAfterMs: number | null;
  neverClosed: boolean;
  heldMs: number | null;
  probes: { atMs: number; up: boolean }[];
};
export type VerifyResult = { exitCode: number; file: string | null; plan: PlannedRequest[] };

export async function runWifiVerify(deps: VerifyDeps): Promise<VerifyResult> {
  const print = (line: string) => (deps.print ?? console.log)(redact(line));
  const now = deps.now ?? Date.now;
  const refuse = (why: string): VerifyResult => {
    print(`Refusing to run: ${why}`);
    return { exitCode: 2, file: null, plan: [] };
  };
  const step = deps.step as Step | undefined;
  if (!step || !STEPS.includes(step)) return refuse(`pass --step ${STEPS.join("|")}.`);
  if (deps.env.DECO_MODE !== "live") return refuse("set DECO_MODE=live.");
  if (!deps.dryRun) {
    if (deps.link !== "ethernet") {
      return refuse("pass --link ethernet: a Wi-Fi write is never run over Wi-Fi.");
    }
    if (needsWord(step) && deps.confirm !== word(step)) {
      return refuse(`this step needs --confirm ${word(step)}.`);
    }
    const route = await (deps.checkLink ?? wiredRouteProblem)(deps.env.DECO_HOST);
    if (route) return refuse(`--link ethernet is not true: ${route}.`);
  }
  const stopped = policyRepo.stopped(deps.db);
  if (stopped) return refuse(`writes are stopped (job ${stopped.jobId}: ${stopped.reason}).`);
  if (loginLockRepo.get(deps.db).locked) return refuse("logins are locked; see the runbook.");
  // Another run's jobs are never resumed here, and one writer at a time.
  const busy = await liveDbRefusal(deps.db, deps.panelRunning ?? panelServerProbe(deps.env));
  if (busy) return refuse(busy);

  const session =
    deps.makeSession?.() ??
    new DecoSession({ db: deps.db, config: sessionConfigFromEnv(deps.env) });
  const inner = createLivePort(session);

  // Timing of the port after the write in progress, relative to its ACK.
  let ackAt: number | null = null;
  let timing: PortTiming | null = null;
  const rel = () => now() - ackAt!;
  const port: RouterPort = {
    read: (name, opts) => inner.read(name, opts),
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
      if (timing && ackAt !== null) {
        timing.probes.push({ atMs: rel(), up });
        if (!up && timing.closedAfterMs === null) timing.closedAfterMs = rel();
        else if (up && timing.closedAfterMs !== null && timing.reopenedAfterMs === null) {
          timing.reopenedAfterMs = rel();
        }
      }
      return up;
    },
  };
  const reads = createReads({ port: inner, session: { status: () => session.status() }, now });
  const gate = createGate({
    db: deps.db,
    mode: "live",
    port,
    session: watched,
    lockout: createLockout(),
    enabledAreas: ["wifi"],
    allowUnverified: true, // scripts/live only
    holdFullWhenNeverClosed: true,
  });

  const startedAt = now();
  let exitCode = 0;
  let firmware: string | null = null;
  let plan: PlannedRequest[] = [];
  const results: {
    label: string;
    jobId: number | null;
    state: string;
    error: string | null;
    port: PortTiming | null;
  }[] = [];
  let finalReads: unknown = null;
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

  try {
    const got: Reads = { wireless: undefined };
    const names = {
      wireless: "WIRELESS_GET",
      fastRoaming: "FAST_ROAMING_GET",
      beamforming: "BEAMFORMING_GET",
      schedule: "WIFI_SCHEDULE_SETTINGS_GET",
    } as const;
    try {
      for (const key of readsFor(step)) got[key] = await inner.read(names[key]);
    } catch (err) {
      if (session.status().state === "login_locked") {
        print(LOCK_MESSAGE);
        stop("the Deco rejected the login");
      } else stop(`could not read the Deco: ${redact(err)}`);
      return { exitCode, file: null, plan: [] };
    }
    firmware = session.status().firmware;
    const planned = planStep(step, got, {
      ssid: deps.ssid,
      password: deps.password,
      band: deps.band,
      confirm: deps.confirm,
    });
    if (!planned.ok) {
      stop(`${planned.why}; nothing sent`);
      return { exitCode, file: null, plan: [] };
    }
    plan = planned.requests;
    print(`step ${step}: ${plan.length} request(s), in order (passwords masked):`);
    plan.forEach((r, i) => {
      print(`  ${i + 1}. ${r.label}`);
      print(`     ${JSON.stringify(maskBody(r.body))}`);
    });
    if (deps.dryRun) {
      print("dry run: nothing was written");
      return { exitCode: 0, file: null, plan };
    }
    if (!deps.yes) {
      print("Not sending: pass --yes to send this. A Wi-Fi write drops devices for 10-30 s.");
      return { exitCode: 2, file: null, plan };
    }
    print("Before this runs: the panel host is on Ethernet, you are at home, the Deco app is");
    print("closed (but ready on a phone as the fallback), no panel server is running.");

    const deps2 = { reads, gate };
    const send = (r: PlannedRequest): Promise<Started> => {
      switch (r.kind) {
        case "guest":
          return saveGuest(deps2, r.req);
        case "main":
          return saveMain(deps2, r.req);
        case "fast-roaming":
          return saveFastRoaming(deps2, r.req);
        case "beamforming":
          return saveBeamforming(deps2, r.req);
        case "schedule":
          return saveSchedule(deps2, r.req);
      }
    };

    let at = "";
    try {
      for (const r of plan) {
        at = r.label;
        ackAt = null;
        timing = {
          closedAfterMs: null,
          reopenedAfterMs: null,
          neverClosed: false,
          heldMs: null,
          probes: [],
        };
        const row = {
          label: r.label,
          jobId: null as number | null,
          state: "refused",
          error: null as string | null,
          port: timing,
        };
        results.push(row);
        const started = await send(r);
        if (!started.ok) {
          row.error = started.error;
          stop(`refused (${started.reason ?? started.kind}): ${started.error}`);
          break;
        }
        if (started.warning) print(`WARNING: ${started.warning}`);
        row.jobId = started.jobId;
        const jobs = await started.finished;
        const job = jobs[0]!;
        row.state = job.state;
        row.error = job.error;
        print(`job ${job.id} (${r.label}): ${job.state}${job.error ? ` - ${job.error}` : ""}`);
        if (job.state !== "done") {
          stop("the job did not finish as done; nothing more is sent");
          break;
        }
        // Hold: the gate probes the port (never faster than the gap) until it has closed and reopened.
        await gate.settled();
        timing.heldMs = ackAt === null ? null : rel();
        timing.neverClosed = timing.closedAfterMs === null;
        print(
          `  port closed: ${timing.neverClosed ? `never (within ${timing.heldMs} ms, provisional)` : `${timing.closedAfterMs} ms`}; ` +
            `reopened: ${timing.reopenedAfterMs ?? "n/a"} ms (probes at least ${limits.lockedPortProbeGapMs} ms apart)`,
        );
        if (!timing.neverClosed && timing.reopenedAfterMs === null) {
          stop(`the control port closed and did not reopen within ${limits.postWriteLockoutMs} ms`);
          break;
        }
      }
    } catch (err) {
      // A send or a fresh read threw: a restore may never have run. Say what is left changed.
      const why = `${redact(err)} while "${at}"; the setting changed by that request (or an earlier one in this step) may still be on its temporary value`;
      try {
        policyRepo.stop(deps.db, {
          reason: `wifi-verify: ${why}`,
          jobId: results.findLast((x) => x.jobId !== null)?.jobId ?? 0,
          at: now(),
        });
      } catch {
        /* keep going: the message below still tells the user */
      }
      stop(`${why}. Check the Deco by hand and restore from the app`);
    }
    timing = null;

    if (exitCode === 0) {
      // Read back what the step touched, once more, after the lock.
      try {
        const after: Reads = { wireless: undefined };
        for (const key of readsFor(step)) after[key] = await inner.read(names[key]);
        finalReads = maskBody(after);
        print("read after the step (passwords masked):");
        print(JSON.stringify(finalReads));
      } catch (err) {
        stop(`the read after the step failed (${redact(err)}); check the Deco by hand`);
      }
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

  const summary = {
    startedAt,
    durationMs: now() - startedAt,
    step,
    link: deps.link,
    firmware,
    probeGapMs: limits.lockedPortProbeGapMs,
    requests: plan.map((r) => ({ label: r.label, body: maskBody(r.body) })),
    results,
    finalReads,
  };
  const dir = deps.outDir ?? join("data", "wifi-verify");
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${new Date(startedAt).toISOString().replace(/[:.]/g, "-")}-${step}.json`);
  writeFileSync(file, `${JSON.stringify(summary, null, 2)}\n`);
  if (exitCode !== 0) print(RUNBOOK);
  print(`results: ${file}`);
  print("session released");
  return { exitCode, file, plan };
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
    console.log("live:wifi-verify talks to the real Deco: set DECO_MODE=live. Refusing to run.");
    process.exitCode = 2;
    return;
  }
  // The temporary password is a secret too: never in a log line.
  if (arg("--password") !== undefined) {
    console.log(
      "--password is not accepted (it would sit in argv): set WIFI_TEMP_PASSWORD instead.",
    );
    process.exitCode = 2;
    return;
  }
  const pw = process.env.WIFI_TEMP_PASSWORD || undefined;
  if (pw) registerSecrets({ ...env, SESSION_SECRET: pw });
  claimLiveDb(env);
  const db = openDb(env.DATA_DIR, env.MIGRATIONS_DIR, dbFileFor("live"));
  try {
    const { exitCode } = await runWifiVerify({
      env,
      db,
      step: arg("--step"),
      ssid: arg("--ssid"),
      password: pw,
      band: arg("--band"),
      confirm: arg("--confirm"),
      yes: args.includes("--yes"),
      dryRun: args.includes("--dry-run"),
      link: arg("--link"),
      outDir: join(env.DATA_DIR, "wifi-verify"),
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
