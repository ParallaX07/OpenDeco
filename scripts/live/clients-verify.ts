// live:clients-verify -- verify the client writes on throwaway targets, one
// step per run, each built by the same feature actions the panel's routes call
// (features/clients/actions.ts), so a run proves the UI's bodies. This script
// builds no frame and no body itself. Body sources: docs/protocol/clients.md.
//
//   vp run live:clients-verify -- --step shape --link ethernet
//   vp run live:clients-verify -- --step reservation-add --ip <free ip> --link ethernet --confirm reservation-add
//   vp run live:clients-verify -- --step reservation-edit --ip <other free ip> ...
//   vp run live:clients-verify -- --step reservation-remove ...
//   vp run live:clients-verify -- --step rename --target <offline index> --name <new> ...
//   vp run live:clients-verify -- --step rename-restore --target <i> ...
//   vp run live:clients-verify -- --step block|unblock --target <i> ...
//   vp run live:clients-verify -- --step type --target <i> --type <wire value> ...   (inferred shape)
//   vp run live:clients-verify -- --step type-writeback|type-restore --target <i> ...
//   vp run live:clients-verify -- --step global-writeback|global-on|global-off ...
//   vp run live:clients-verify -- --step isolation-writeback|isolation|isolation-restore --target <i> ...
//   vp run live:clients-verify -- --step global-off --leave-flagged ...        (emergency, see below)
//   vp run live:clients-verify -- --step mesh-writeback|mesh|mesh-restore --target <i> ...
//   vp run live:clients-verify -- --step link-writeback|link-pin|link-auto --target <i> ...
//   vp run live:clients-verify -- --step remove --target <offline index> ...   (no undo)
//   vp run live:clients-verify -- --step clear-all ...                         (no undo)
//
//   needs DECO_MODE=live, DECO_HOST, DECO_EMAIL, DECO_PASSWORD; close the Deco
//   app first; the panel host on Ethernet; no panel server running.
//
// Every step is a DRY RUN (the body is printed, nothing is sent) unless
// `--confirm <step>` is given.
//
// Order (docs/protocol/clients.md, safe test plan): shape (read only), the three
// reservation steps on the throwaway MAC 02-00-00-00-00-01, rename and restore
// on an OFFLINE client, block and unblock of an OFFLINE client, then (only
// with a separate go-ahead) type. Then each client setting, each with its own
// go-ahead: write-back, change, restore. remove and clear-all come last: they
// cannot be undone.
//
// Device Isolation is four steps in the app's order, each its own job and go-ahead:
// global-on (nobody flagged), isolation (switch on), isolation-restore (switch on),
// global-off (nobody flagged). The Deco ignored the flag while the switch was off.
// block takes an offline client, or an online phone (which loses Wi-Fi until unblock).
// global-on, isolation and block save their undo record before sending, so a killed run
// can still be undone once its job is no longer in flight. isolation takes a phone only.
// If a flag cannot be removed, global-off --leave-flagged still turns the switch
// off: with the switch off nobody is isolated.
//
// Safety: every write goes through the write gate (snapshot, send, lockout,
// read-back verify, audit). The block guard and reservation checks of the
// feature still apply (the panel host, this device, Deco units and the gateway
// are refused). A backstop on the gate refuses any body that names a MAC other
// than the step's one target (the throwaway for reservations; for clear-all the
// offline clients `shape` listed). Targets are chosen by the index `shape`
// printed (offline clients first, then online ones); the full MACs
// live in a git-ignored local file under data/ and are never printed. One
// login, never retried (a rejection sets the persisted login lock). Run
// by hand only, and attended.

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { macKey, parseMac } from "../../src/shared/mac.ts";
import { ipv4ToInt, intToIpv4 } from "../../src/shared/ipv4.ts";
import {
  CLIENT_TYPE_WIRE,
  PIN_CONFIRM,
  REMOVE_ALL_CONFIRM,
  clientNameSchema,
} from "../../src/shared/schemas/clients.ts";
import { clientIsolationResultSchema } from "../../src/shared/schemas/routerReads.ts";
import { closeDb, dbFileFor, openDb, type Db } from "../../src/server/db/client.ts";
import { createLivePort, type RouterPort, type WriteBody } from "../../src/server/deco/port.ts";
import {
  DecoSession,
  sessionConfigFromEnv,
  type SessionDeps,
} from "../../src/server/deco/session.ts";
import { loadDotEnv, parseEnv, type Env } from "../../src/server/env.ts";
import {
  addReservation,
  blockClient,
  editReservation,
  removeReservation,
  renameClient,
  setClientType,
  unblockClient,
  type ActionDeps,
} from "../../src/server/features/clients/actions.ts";
import {
  clearOfflineClients,
  removeClient,
  setClientIsolation,
  setClientMesh,
  setGlobalIsolation,
  setLinkPriority,
} from "../../src/server/features/clients/settings.ts";
import {
  COULD_NOT_VERIFY,
  REMOVE_UNPROVEN,
  isPin,
  type LinkPriority,
} from "../../src/server/gate/clientBody.ts";
import {
  findBlocked,
  findClient,
  loadContext,
  type ClientsContext,
} from "../../src/server/features/clients/context.ts";
import {
  checkReservationIp,
  localHostIdentity,
  type HostSource,
} from "../../src/server/features/clients/guard.ts";
import type { Started } from "../../src/server/features/ipv6/ipv6.ts";
import { createReads, ReadsUnavailableError } from "../../src/server/features/reads.ts";
import { createGate, type Gate } from "../../src/server/gate/jobs.ts";
import { createLockout } from "../../src/server/gate/lockout.ts";
import { GateRefusedError, policyRepo } from "../../src/server/gate/policy.ts";
import { limits } from "../../src/server/limits.ts";
import { redact, registerSecrets } from "../../src/server/log.ts";
import { loginLockRepo } from "../../src/server/repos/loginLockRepo.ts";
import { LOCK_MESSAGE } from "./snapshot.ts";
import { claimLiveDb, liveDbRefusal, panelServerProbe } from "./lib/preflight.ts";
import { onInterrupt, settleRun, stopAfterSend } from "./lib/stop.ts";

export const THROWAWAY_MAC = "02-00-00-00-00-01";

export const STEPS = [
  "shape",
  "reservation-add",
  "reservation-edit",
  "reservation-remove",
  "rename",
  "rename-restore",
  "block",
  "unblock",
  "type-writeback",
  "type",
  "type-restore",
  "global-writeback",
  "global-on",
  "global-off",
  "isolation-writeback",
  "isolation",
  "isolation-restore",
  "mesh-writeback",
  "mesh",
  "mesh-restore",
  "link-writeback",
  "link-pin",
  "link-auto",
  "remove",
  "clear-all",
] as const;
export type Step = (typeof STEPS)[number];
const RESERVATION_STEPS: readonly Step[] = [
  "reservation-add",
  "reservation-edit",
  "reservation-remove",
];
const OFFLINE_STEPS: readonly Step[] = [
  "rename",
  "rename-restore",
  "block",
  "unblock",
  "type-writeback",
  "type",
  "type-restore",
  "remove",
];
const ONLINE_STEPS: readonly Step[] = [
  "isolation-writeback",
  "isolation",
  "isolation-restore",
  "mesh-writeback",
  "mesh",
  "mesh-restore",
  "link-writeback",
  "link-pin",
];
// link-auto takes either: going back to Auto must work for a device that dropped off.
const TARGET_STEPS: readonly Step[] = [...OFFLINE_STEPS, ...ONLINE_STEPS, "link-auto"];
const WRITE_BACKS: readonly Step[] = STEPS.filter((s) => s.endsWith("-writeback"));
// The inferred shapes: the feature actions send them for these steps only.
const INFERRED = /^(type|global|isolation|mesh|link)|^(remove|clear-all)$/;

// docs/safety.md, Recovery runbook, plus the app screens that undo each write.
export const RUNBOOK =
  "A write did not verify: open the audit log in the panel (before/after values), then undo it in " +
  "the Deco app: Advanced -> Address Reservation (remove 02-00-00-00-00-01), Clients -> the device " +
  "-> name, type, Device Isolation, Mesh Technology or Specified Connection (set Auto), or More -> " +
  "Block List / Device Isolation. A removed device cannot be put back. Don't retry the step.";

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => v !== null && typeof v === "object" && !Array.isArray(v);
const MAC6 = /^[0-9a-f]{2}([:-][0-9a-f]{2}){5}$/i;
const unb64 = (s: string | undefined) => Buffer.from(s ?? "", "base64").toString("utf8");

// Only the last two octets show; a placeholder MAC shows its last four characters.
export function maskMac(mac: string): string {
  if (MAC6.test(mac)) {
    const sep = mac.includes(":") ? ":" : "-";
    return mac
      .split(/[:-]/)
      .map((o, i) => (i < 4 ? "**" : o))
      .join(sep);
  }
  return mac.length <= 4 ? mac : `${"*".repeat(mac.length - 4)}${mac.slice(-4)}`;
}

// Separator and case of a MAC, e.g. "upper-dash"; "other" if it is not 6 hex octets.
export function macPattern(mac: string): string {
  if (!MAC6.test(mac)) return "other";
  const hex = mac.replace(/[:-]/g, "");
  const kase = hex === hex.toUpperCase() ? "upper" : hex === hex.toLowerCase() ? "lower" : "mixed";
  return `${kase}-${mac.includes(":") ? "colon" : "dash"}`;
}

// Masks every string that looks like a MAC (or is one of `known`), anywhere in a value.
export function maskDeep<T>(value: T, known: ReadonlySet<string> = new Set()): T {
  const walk = (v: unknown): unknown => {
    if (typeof v === "string") {
      return MAC6.test(v) || known.has(macKey(v)) ? maskMac(v) : v;
    }
    if (Array.isArray(v)) return v.map(walk);
    if (isObj(v)) return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)]));
    return v;
  };
  return walk(value) as T;
}

// Every MAC a write body names (rename/type/block entries, unblock and
// reservation lists, the edit's original and new MAC).
export function macsOf(body: WriteBody): string[] {
  const p = isObj(body.params) ? body.params : {};
  const out: string[] = [];
  for (const key of ["client_list", "reservation_list"]) {
    const list = p[key];
    if (!Array.isArray(list)) continue;
    for (const item of list) {
      if (typeof item === "string") out.push(item);
      else if (isObj(item) && typeof item.mac === "string") out.push(item.mac);
    }
  }
  for (const key of ["mac", "original_mac"]) if (typeof p[key] === "string") out.push(p[key]);
  return out;
}

type Target = {
  index: number;
  mac: string;
  masked: string;
  nameB64: string;
  name: string;
  clientType: string | null;
  // Already on the block list (such a client is never renamed or blocked here).
  blocked: boolean;
  online: boolean;
};

// A finished change that is not yet put back. Kept (full MAC, git-ignored) so a
// restore step acts on this exact MAC and only while the device still holds the
// value the write set. "global" (the Device Isolation switch) names no device.
// `unverified`: the job could not tell whether it applied (the device dropped off).
type Pending = {
  kind: "rename" | "type" | "block" | "isolation" | "mesh" | "link" | "global";
  mac: string;
  masked: string;
  original: string | null;
  set: string;
  at: number;
  unverified?: boolean;
  // Saved before the send and never completed (the run was killed). A restore still only
  // acts when the fresh read shows the value `set`.
  pending?: boolean;
};
const RESTORES = {
  "rename-restore": "rename",
  "type-restore": "type",
  unblock: "block",
  "global-off": "global",
  "isolation-restore": "isolation",
  "mesh-restore": "mesh",
  "link-auto": "link",
} as const;
const CHANGES = {
  rename: "rename",
  type: "type",
  block: "block",
  "global-on": "global",
  isolation: "isolation",
  mesh: "mesh",
  "link-pin": "link",
} as const;
const SWITCH_KEY = { isolation: "enable_isolation", mesh: "client_mesh" } as const;

export const SWITCH_LEFT_ON =
  "Device Isolation is (or may be) still ON. Turn it off in the Deco app (More -> Device " +
  "Isolation), or run --step global-off here (after the writes stop is cleared; add " +
  "--leave-flagged if a device's flag could not be removed).";

export type VerifyDeps = {
  env: Env;
  // Tests: whether a panel server is running (default: its port on this host answers).
  panelRunning?: () => Promise<boolean>;
  // The LIVE database (dbFileFor("live")); tests pass a temp one.
  db: Db;
  step?: string;
  ip?: string;
  target?: string;
  name?: string;
  type?: string;
  // Only the throwaway MAC is accepted; the flag exists so a typo is refused.
  mac?: string;
  confirm?: string;
  link?: string;
  dryRun?: boolean;
  // global-off only: turn the switch off although a device is still flagged.
  leaveFlagged?: boolean;
  makeSession?: () => DecoSession;
  // The panel host's own addresses (the block guard needs one on the Deco's LAN).
  host?: HostSource;
  outDir?: string;
  now?: () => number;
  print?: (line: string) => void;
};

export type VerifyResult = { exitCode: number; file: string | null; bodies: WriteBody[] };

const DRY_RUN = Symbol("dry-run");

export async function runClientsVerify(deps: VerifyDeps): Promise<VerifyResult> {
  const print = (line: string) => (deps.print ?? console.log)(redact(line));
  const now = deps.now ?? Date.now;
  const refuse = (why: string): VerifyResult => {
    print(`Refusing to run: ${why}`);
    return { exitCode: 2, file: null, bodies: [] };
  };

  const step = deps.step as Step | undefined;
  if (!step || !STEPS.includes(step)) return refuse(`pass --step ${STEPS.join("|")}.`);
  const isWrite = step !== "shape";
  if (deps.env.DECO_MODE !== "live") return refuse("set DECO_MODE=live.");
  if (isWrite && deps.confirm !== undefined && deps.confirm !== step) {
    return refuse(`pass --confirm ${step} (the step's own name).`);
  }
  const dryRun = isWrite && (deps.dryRun === true || deps.confirm === undefined);
  if (isWrite && !dryRun && deps.link !== "ethernet") {
    return refuse("pass --link ethernet: these writes are never run over Wi-Fi.");
  }
  if (
    RESERVATION_STEPS.includes(step) &&
    deps.mac !== undefined &&
    parseMac(deps.mac) !== THROWAWAY_MAC
  ) {
    return refuse(`reservation steps only ever touch ${THROWAWAY_MAC}.`);
  }
  if (step === "reservation-add" || step === "reservation-edit") {
    if (ipv4ToInt(deps.ip ?? "") === null) return refuse(`--step ${step} needs --ip <ipv4>.`);
  }
  if (TARGET_STEPS.includes(step) && !/^\d+$/.test(deps.target ?? "")) {
    return refuse(`--step ${step} needs --target <index from shape>.`);
  }
  if (step === "rename" && !clientNameSchema.safeParse(deps.name).success) {
    return refuse("--step rename needs a valid --name <new> (not blank, no control characters).");
  }
  if (step === "type" && !(CLIENT_TYPE_WIRE as readonly string[]).includes(deps.type ?? "")) {
    return refuse(`--step type needs --type ${CLIENT_TYPE_WIRE.join("|")}.`);
  }
  const stopped = policyRepo.stopped(deps.db);
  if (stopped) return refuse(`writes are stopped (job ${stopped.jobId}: ${stopped.reason}).`);
  if (loginLockRepo.get(deps.db).locked) return refuse("logins are locked; see the runbook.");
  // Another run's jobs are never resumed here, and one writer at a time.
  const busy = await liveDbRefusal(deps.db, deps.panelRunning ?? panelServerProbe(deps.env));
  if (busy) return refuse(busy);

  const dir = deps.outDir ?? join("data", "clients-verify");
  mkdirSync(dir, { recursive: true });
  const targetsFile = join(dir, "targets.local.json");

  const pendingFile = join(dir, "pending.local.json");
  const readPending = (): Pending[] => {
    try {
      return JSON.parse(readFileSync(pendingFile, "utf8")) as Pending[];
    } catch {
      return [];
    }
  };
  const pending = readPending();
  // A new `shape` rewrites the target indexes: not while something is unrestored.
  // An unverified one does not block: its restore is found by MAC, whatever the index.
  if (step === "shape" && pending.some((p) => !p.unverified)) {
    return refuse(
      `unrestored writes (${pending.map((p) => `${p.kind} ${p.masked}`).join(", ")}): restore them before running shape again.`,
    );
  }

  // Resolve the target before logging in (a stale or missing map sends nothing).
  let target: Target | null = null;
  let record: Pending | null = null;
  // The offline clients `shape` listed: all clear-all may name.
  let listed: Target[] = [];
  if (TARGET_STEPS.includes(step) || step === "clear-all") {
    let map: Target[];
    try {
      map = JSON.parse(readFileSync(targetsFile, "utf8")) as Target[];
    } catch {
      return refuse("no targets file: run --step shape first.");
    }
    if (step === "clear-all") listed = map.filter((t) => !t.online && !t.blocked);
    else {
      target = map.find((t) => t.index === Number(deps.target)) ?? null;
      if (!target) return refuse(`no target ${deps.target} in the targets file.`);
      if (step === "rename" && target.nameB64 === "") {
        return refuse("that client has no name; not usable for the rename check.");
      }
    }
  }
  const kindOfChange = CHANGES[step as keyof typeof CHANGES];
  const kindOfRestore = RESTORES[step as keyof typeof RESTORES];
  const sameTarget = (p: Pending) => macKey(p.mac) === macKey(target?.mac ?? "");
  if (kindOfChange && pending.some((p) => p.kind === kindOfChange && sameTarget(p))) {
    return refuse(`there is already an unrestored ${kindOfChange}; restore it first.`);
  }
  if (kindOfRestore) {
    // The newest unrestored record for this MAC, of the matching write. Nothing else is
    // ever "restored": a state this script did not set was chosen by someone, so it stays.
    record = pending.findLast((p) => p.kind === kindOfRestore && sameTarget(p)) ?? null;
    if (!record) return refuse(`no finished ${kindOfRestore} to undo.`);
  }

  const session =
    deps.makeSession?.() ??
    new DecoSession({ db: deps.db, config: sessionConfigFromEnv(deps.env) } satisfies SessionDeps);
  const inner = createLivePort(session);

  // Timestamps for the write in progress, relative to its acknowledgement.
  const timing = {
    readAfterAckMs: null as number | null,
    readAfterAckSameLink: null as boolean | null,
    closedAfterMs: null as number | null,
    reopenedAfterMs: null as number | null,
    heldMs: null as number | null,
    probeGapMs: limits.lockedPortProbeGapMs,
    probes: [] as { atMs: number; up: boolean }[],
  };
  let ackAt: number | null = null;
  const rel = () => now() - ackAt!;
  const port: RouterPort = {
    async read(name, opts) {
      const value = await inner.read(name, opts);
      if (ackAt !== null && timing.readAfterAckMs === null) {
        timing.readAfterAckMs = rel();
        timing.readAfterAckSameLink = Boolean(opts?.existingLinkOnly);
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
        timing.probes.push({ atMs: rel(), up });
        if (!up && timing.closedAfterMs === null) timing.closedAfterMs = rel();
        else if (up && timing.closedAfterMs !== null && timing.reopenedAfterMs === null) {
          timing.reopenedAfterMs = rel();
        }
      }
      return up;
    },
  };
  const realGate: Gate = createGate({
    db: deps.db,
    mode: "live",
    port,
    session: watched,
    lockout: createLockout(),
    enabledAreas: ["clients", "reservations"],
    allowUnverified: true,
    holdFullWhenNeverClosed: true,
  });

  // The only MACs a body may name this run.
  const allowed = new Set<string>(listed.map((t) => macKey(t.mac)));
  const recordsFirst = step === "global-on" || step === "isolation" || step === "block";
  if (RESERVATION_STEPS.includes(step)) allowed.add(macKey(THROWAWAY_MAC));
  if (target) allowed.add(macKey(target.mac));
  const sentBodies: WriteBody[] = [];
  let sentWrite: string | null = null;
  // Shows each body (MACs masked), enforces the one-target rule, then submits.
  const gate: Pick<Gate, "submit" | "preflight"> = {
    preflight: (area) => realGate.preflight(area),
    submit(spec) {
      const stray = macsOf(spec.body).filter((m) => !allowed.has(macKey(m)));
      if (stray.length > 0) {
        throw new GateRefusedError(
          "bad_spec",
          "the body names a MAC that is not this step's target",
        );
      }
      print(`will send ${spec.write}:`);
      print(JSON.stringify(maskDeep(spec.body, allowed)));
      if (dryRun) throw DRY_RUN;
      sentBodies.push(spec.body);
      // On disk before the send: a killed run must not leave the undo refused.
      if (recordsFirst) updatePending(target, step, true);
      sentWrite = spec.write;
      if (step === "global-on") switchLeftOn = true;
      return realGate.submit(spec);
    },
  };

  const reads = createReads({ port, session: { status: () => session.status() }, now });
  const host = deps.host ?? localHostIdentity;
  const actionDeps: ActionDeps = {
    reads,
    gate,
    db: deps.db,
    host,
    // Inferred shapes: only this script, for their own steps.
    verifiedShapes: INFERRED.test(step),
  };
  // Loopback: the panel host's own request, as the panel's browser would be.
  const who = { requesterIp: "127.0.0.1" };

  const startedAt = now();
  let exitCode = 0;
  let firmware: string | null = null;
  const summary: Obj = {};
  let job: { id: number; state: string; error: string | null } | null = null;
  // Set once the switch is seen on, or a write to turn it on is about to go.
  let switchLeftOn = false;
  const haltIfSent = stopAfterSend(deps.db, now, () => realGate.createdIds());
  // Ctrl-C or kill: revert any pending change, persist the stop, let go of the session.
  const offInterrupt = onInterrupt({
    db: deps.db,
    gate: realGate,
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
    if (switchLeftOn) print(SWITCH_LEFT_ON);
  };

  try {
    let ctx: ClientsContext;
    try {
      ctx = await loadContext(reads, { requesterIp: who.requesterIp, host: host() });
    } catch (err) {
      if (session.status().state === "login_locked") {
        print(LOCK_MESSAGE);
        stop("the Deco rejected the login");
      } else {
        stop(
          `could not read the lists: ${err instanceof ReadsUnavailableError ? err.message : redact(err)}`,
        );
      }
      return { exitCode, file: null, bodies: [] };
    }
    firmware = session.status().firmware;

    if (step === "shape") {
      Object.assign(summary, shapeOf(ctx, targetsFile, print));
    } else {
      // A target must still be the same offline device, matched by its full MAC,
      // its masked form and its name (the old or, for a restore, the new one).
      if (target) {
        const entry = findClient(ctx, target.mac);
        const blockedEntry = findBlocked(ctx, target.mac);
        // An unblock may find the device only on the block list.
        const current = entry ?? (step === "unblock" ? blockedEntry : undefined);
        const names = new Set([step === "rename-restore" ? record!.set : target.nameB64]);
        const held =
          step === "type-restore"
            ? entry?.client_type
            : step === "isolation-restore" || step === "mesh-restore"
              ? String(entry?.[SWITCH_KEY[record!.kind as "isolation" | "mesh"]])
              : record?.set;
        if (ONLINE_STEPS.includes(step) && entry?.online !== true) {
          stop(`target ${target.index} (${target.masked}) is offline; nothing sent`);
          return { exitCode, file: null, bodies: [] };
        }
        // Already back (the change never took, or someone undid it): nothing to send.
        const original = record?.original;
        const link0 = entry?.link_priority as LinkPriority | undefined;
        if (
          (step === "type-restore" && entry?.client_type === original) ||
          ((step === "isolation-restore" || step === "mesh-restore") && held === original) ||
          (step === "link-auto" && link0 !== undefined && !isPin(link0)) ||
          (step === "unblock" && !blockedEntry)
        ) {
          return alreadyBack(`target ${target.index}`);
        }
        const mismatch =
          !current ||
          maskMac(current.mac) !== target.masked ||
          (entry && !names.has(entry.name ?? "")) ||
          (record !== null && held !== record.set);
        if (mismatch) {
          stop(
            `target ${target.index} no longer matches (${target.masked}) or no longer holds the value the write set; nothing sent`,
          );
          return { exitCode, file: null, bodies: [] };
        }
        // An online phone may be blocked (blockClient's guards still apply); unblock takes
        // the device however it reads.
        const onlineBlock = step === "block" && entry?.online === true;
        if (onlineBlock) {
          print(`target: ${unb64(entry.name)} ${target.masked} (${entry.client_type ?? "-"})`);
          if (entry.client_type !== "phone") {
            stop("only a phone may be blocked while it is online; nothing sent");
            return { exitCode, file: null, bodies: [] };
          }
          print("WARNING: this phone loses Wi-Fi until --step unblock");
        }
        const anyState = onlineBlock || step === "unblock";
        if (OFFLINE_STEPS.includes(step) && !anyState && entry && entry.online !== false) {
          stop(
            `target ${target.index} (${target.masked}) is online; only offline clients; nothing sent`,
          );
          return { exitCode, file: null, bodies: [] };
        }
        const link = entry?.link_priority as LinkPriority | undefined;
        if (step === "link-pin" && (!link || isPin(link))) {
          stop(`target ${target.index} is not on Auto (someone set it); nothing sent`);
          return { exitCode, file: null, bodies: [] };
        }
        if (step !== "unblock" && blockedEntry) {
          stop(`target ${target.index} (${target.masked}) is on the block list; nothing sent`);
          return { exitCode, file: null, bodies: [] };
        }
        summary.targetIndex = target.index;
        summary.target = {
          masked: target.masked,
          name: target.name,
          clientType: target.clientType,
        };
        summary.originalNameB64 = entry?.name ?? null;
        summary.originalType = entry?.client_type ?? null;
        summary.originalSettings = settingsOf(entry);
      }
      if (step === "reservation-add") {
        summary.ip = deps.ip;
      }
      if (step === "global-off" && !(await globalEnabled())) return alreadyBack("the switch");
      const blocker = await switchBlocker(ctx);
      if (blocker) {
        stop(`${blocker}; nothing sent`);
        return { exitCode, file: null, bodies: [] };
      }

      let started: Started;
      try {
        started = await runAction();
      } catch (err) {
        if (err === DRY_RUN) {
          print("dry run: nothing was written");
          return { exitCode: 0, file: null, bodies: [] };
        }
        throw err;
      }
      if (!started.ok) {
        if (recordsFirst) dropPending();
        stop(`refused (${started.reason ?? started.kind}): ${started.error}`);
        return { exitCode, file: null, bodies: [] };
      }
      const [done] = await started.finished;
      job = done ? { id: done.id, state: done.state, error: done.error } : null;
      print(`job ${job?.id}: ${job?.state}${job?.error ? ` - ${job.error}` : ""}`);
      // Record before anything else can fail: a write that was sent and did not end
      // restored may be on the Deco, so the restore and shape guards must know.
      if (kindOfChange || kindOfRestore) {
        if (kindOfRestore ? job?.state === "done" : job?.state !== "restored") {
          updatePending(target, step);
        } else if (recordsFirst) {
          dropPending();
        }
      }
      // A switch that reads off again is not left on.
      if (step === "global-on" && job?.state === "restored") switchLeftOn = false;
      if (step === "global-off" && job?.state === "done") switchLeftOn = false;
      if (job?.state !== "done") stop("the job did not finish as done");
      else if (job.error?.startsWith(REMOVE_UNPROVEN)) {
        stop(`the removal is ${job.error}; do not promote it on this run`);
      } else {
        // The lock hold: connect-only probes, never faster than the gap.
        await realGate.settled();
        timing.heldMs = ackAt === null ? null : rel();
        if (policyRepo.stopped(deps.db)) stop("writes were stopped by the gate");
        try {
          summary.postRead = await postRead();
        } catch (err) {
          stop(`the read after the step failed (${redact(err)}); check the Deco by hand`);
        }
      }
    }
  } catch (err) {
    // Anything thrown after a write was sent (the pending file, a read) leaves it unrecorded.
    if (sentWrite !== null) stop(`the run failed after sending (${redact(err)})`);
    throw err;
  } finally {
    // Every job this run queued (an undo included) finishes while the session and
    // the database are still open; a change still waiting for Keep or Revert is
    // reverted and writes stop. Only then is a held stop applied.
    await settleRun({ gate: realGate, halt: haltIfSent, print });
    // Always let go of the Deco's one admin session.
    await session.close();
    offInterrupt();
    // A stop held back while a job of this run was moving (it would have refused it).
    const halted = haltIfSent.flush();
    if (halted) print(halted);
  }

  const known = new Set<string>([...allowed, ...(target ? [macKey(target.mac)] : [])]);
  const result = maskDeep(
    {
      startedAt,
      step,
      link: deps.link ?? null,
      firmware,
      bodies: sentBodies,
      write: sentWrite,
      job,
      timing: isWrite ? timing : undefined,
      ...summary,
    },
    known,
  );
  const file = join(dir, `${new Date(startedAt).toISOString().replace(/[:.]/g, "-")}-${step}.json`);
  try {
    writeFileSync(file, `${JSON.stringify(result, null, 2)}\n`);
  } catch (err) {
    if (sentWrite !== null) stop(`the results could not be saved (${redact(err)})`);
    throw err;
  }
  if (isWrite && job) {
    const secs = (ms: number | null) => (ms === null ? "n/a" : `${(ms / 1000).toFixed(1)} s`);
    print(
      `[ethernet] ${sentWrite}: read after ACK ${secs(timing.readAfterAckMs)}; control port ` +
        (timing.closedAfterMs === null
          ? `never closed within ${secs(timing.heldMs)} (provisional)`
          : `closed after ${secs(timing.closedAfterMs)}, reopened after ${secs(timing.reopenedAfterMs)}`) +
        ` (probes every ${secs(timing.probeGapMs)}); firmware ${firmware ?? "unknown"}`,
    );
  }
  if (exitCode !== 0) print(RUNBOOK);
  else if (switchLeftOn) print(SWITCH_LEFT_ON);
  print(`results: ${file}`);
  print("session released");
  return { exitCode, file, bodies: sentBodies };

  // Nothing to restore: the change never took, or someone undid it.
  function alreadyBack(what: string): VerifyResult {
    if (!dryRun) {
      writePending(readPending().filter((p) => !(p.kind === record!.kind && sameTarget(p))));
    }
    print(`${what} already holds its value from before; ${dryRun ? "dry run" : "record cleared"}`);
    return { exitCode: 0, file: null, bodies: [] };
  }

  // The record saved before a send that turned out to change nothing.
  function dropPending() {
    const mac = macKey(target?.mac ?? "");
    writePending(readPending().filter((p) => !(macKey(p.mac) === mac && p.kind === kindOfChange)));
  }

  // A change is kept until its restore finishes.
  function updatePending(t: Target | null, which: Step, sending = false) {
    const mac = t?.mac ?? "";
    const kind = (CHANGES[which as keyof typeof CHANGES] ??
      RESTORES[which as keyof typeof RESTORES])!;
    const rest = readPending().filter((p) => !(macKey(p.mac) === macKey(mac) && p.kind === kind));
    if (which in CHANGES) {
      const params = sentBodies[0]?.params as { client_list?: { name?: string }[] } | undefined;
      const item = params?.client_list?.[0];
      const switches = summary.originalSettings as ReturnType<typeof settingsOf> | undefined;
      const was = switches?.[kind === "mesh" ? "mesh" : "isolation"] === true ? "true" : "false";
      const values: Partial<Record<Pending["kind"], [string | null, string]>> = {
        rename: [(summary.originalNameB64 as string | null) ?? null, item?.name ?? ""],
        type: [(summary.originalType as string | null) ?? null, deps.type ?? ""],
        block: [null, "blocked"],
        global: ["false", "true"],
        link: ["auto", "pin"],
        isolation: [was, String(was !== "true")],
        mesh: [was, String(was !== "true")],
      };
      const [original, set] = values[kind]!;
      const unverified = job?.error?.includes(`${COULD_NOT_VERIFY}:`) === true;
      const masked = t?.masked ?? "";
      const flags = { unverified, ...(sending && { pending: true }) };
      rest.push({ kind, mac, masked, original, set, at: now(), ...flags });
    }
    writePending(rest);
  }

  function writePending(records: Pending[]) {
    writeFileSync(pendingFile, `${JSON.stringify(records, null, 2)}\n`);
  }

  // The Device Isolation switch isolates the whole list, so it goes on with an empty list and
  // off with an empty list; only the one target is added while it is on.
  async function switchBlocker(ctx: ClientsContext): Promise<string | null> {
    if (step === "global-writeback") {
      return (await globalEnabled())
        ? "Device Isolation is on and this script did not check who it isolates: ask the user"
        : null;
    }
    if (!["global-on", "global-off", "isolation", "isolation-restore"].includes(step!)) return null;
    const flagged = ctx.clients.filter((c) => c.enable_isolation === true);
    const list = flagged.map((c) => `${unb64(c.name)} ${maskMac(c.mac)}`).join(", ");
    print(`on the isolation list: ${list || "none"}`);
    if (step === "isolation") {
      const entry = findClient(ctx, target!.mac);
      print(
        `target: ${unb64(entry?.name)} ${target!.masked} (${entry?.client_type ?? "type unknown"})`,
      );
      // Nothing but a phone: isolating the NAS or a server cuts everyone off from it.
      if (entry?.client_type !== "phone") return "only a phone may be isolated";
    }
    if (step === "global-on") {
      // An entry that does not say may be on the list.
      if (ctx.clients.some((c) => typeof c.enable_isolation !== "boolean")) {
        return "the Deco does not say for every device whether it is on the isolation list";
      }
      return flagged.length > 0
        ? "the isolation list is not empty: turning the switch on would isolate it (ask the user)"
        : null;
    }
    if (step === "global-off") {
      switchLeftOn = !dryRun;
      if (flagged.length === 0) return null;
      if (!deps.leaveFlagged) {
        return "a device is still on the isolation list: run --step isolation-restore first, or add --leave-flagged";
      }
      print(
        `WARNING: ${list} stays on the isolation list and will be isolated if the switch is turned on again; remove it in the Deco app`,
      );
      return null;
    }
    if (!(await globalEnabled())) {
      return step === "isolation"
        ? "Device Isolation is off and the Deco ignores the flag then: run --step global-on first"
        : "Device Isolation is off and the Deco ignores the flag then: remove it in the Deco app";
    }
    switchLeftOn = !dryRun;
    // A flag that is already there was set by someone else, the target's included.
    return step === "isolation" && flagged.length > 0
      ? "the isolation list is not empty (ask the user)"
      : null;
  }

  function runAction(): Promise<Started> {
    const mac = target?.mac ?? THROWAWAY_MAC;
    switch (step) {
      case "reservation-add":
        return addReservation(actionDeps, who, { mac, ip: deps.ip! });
      case "reservation-edit":
        return editReservation(actionDeps, who, { mac, ip: deps.ip! });
      case "reservation-remove":
        return removeReservation(actionDeps, who, { mac });
      case "rename":
        return renameClient(actionDeps, who, { mac, name: deps.name! });
      case "rename-restore":
        // The recorded base64, sent exactly as read.
        return renameClient(actionDeps, who, { mac, nameB64: record!.original! });
      case "block":
        return blockClient(actionDeps, who, { mac });
      case "unblock":
        return unblockClient(actionDeps, who, { mac });
      case "type-writeback": {
        const type = String(summary.originalType);
        return setClientType(actionDeps, who, { mac, type }, { writeBack: true });
      }
      case "type":
        return setClientType(actionDeps, who, { mac, type: deps.type! });
      case "type-restore":
        return setClientType(actionDeps, who, { mac, type: record!.original! });
      case "global-writeback":
        return globalEnabled().then((enabled) =>
          setGlobalIsolation(actionDeps, who, { enabled }, { writeBack: true }),
        );
      case "global-on":
      case "global-off":
        return setGlobalIsolation(actionDeps, who, { enabled: step === "global-on" });
      case "isolation-writeback":
      case "isolation":
      case "isolation-restore":
      case "mesh-writeback":
      case "mesh":
      case "mesh-restore": {
        const kind = step.startsWith("mesh") ? "mesh" : "isolation";
        const was = (summary.originalSettings as Obj)[kind] === true;
        const writeBack = WRITE_BACKS.includes(step);
        const enabled = writeBack ? was : record ? record.original === "true" : !was;
        const set = kind === "mesh" ? setClientMesh : setClientIsolation;
        return set(actionDeps, who, { mac, enabled }, { writeBack });
      }
      case "link-writeback": {
        const p = (summary.originalSettings as { link: LinkPriority }).link;
        return setLinkPriority(
          actionDeps,
          who,
          {
            mac,
            node: p.device_auto ? null : p.device_id!,
            band: p.band_auto ? null : (p.band![0] as "band2_4" | "band5"),
            confirm: PIN_CONFIRM,
          },
          { writeBack: true },
        );
      }
      case "link-pin": {
        // Where the device is connected right now, so the pin does not move it.
        const at = (summary.originalSettings as { connected: Obj | null }).connected;
        const band = (at?.connection_type as string[] | undefined)?.[0];
        return Promise.resolve(
          typeof at?.device_id === "string" && (band === "band2_4" || band === "band5")
            ? setLinkPriority(actionDeps, who, {
                mac,
                node: at.device_id,
                band,
                confirm: PIN_CONFIRM,
              })
            : {
                ok: false as const,
                kind: "conflict" as const,
                reason: "unsupported",
                error: "The Deco did not report which Deco and band the device is on.",
              },
        );
      }
      case "link-auto":
        return setLinkPriority(actionDeps, who, { mac, node: null, band: null });
      case "remove":
        return removeClient(actionDeps, who, { mac });
      case "clear-all":
        return clearOfflineClients(actionDeps, who, { confirm: REMOVE_ALL_CONFIRM });
      default:
        throw new Error(`no action for ${step}`);
    }
  }

  async function globalEnabled(): Promise<boolean> {
    const r = await reads.get("CLIENT_ISOLATION_GET");
    return clientIsolationResultSchema.parse(r.value).enable;
  }

  // The list the step changed, MACs masked: the target's entry, or the whole
  // blocked / reservation list.
  async function postRead(): Promise<unknown> {
    const fresh = await loadContext(reads, { requesterIp: who.requesterIp, host: host() });
    if (step === "block" || step === "unblock") {
      return {
        blockedCount: fresh.blocked.length,
        targetBlocked: target ? findBlocked(fresh, target.mac) !== undefined : null,
        blocked: fresh.blocked.map((b) => ({
          mac: b.mac,
          name: unb64(b.name),
          type: b.client_type,
        })),
      };
    }
    if (RESERVATION_STEPS.includes(step!)) {
      return { reservations: fresh.reservations };
    }
    if (step!.startsWith("global")) {
      return {
        enabled: await globalEnabled(),
        isolated: fresh.clients.filter((c) => c.enable_isolation === true).length,
      };
    }
    if (step === "remove" || step === "clear-all") {
      const gone = sentBodies.flatMap(macsOf).filter((m) => !findClient(fresh, m));
      return { removed: gone.length, clients: fresh.clients.length };
    }
    const entry = target ? findClient(fresh, target.mac) : undefined;
    return {
      target: entry
        ? { name: unb64(entry.name), client_type: entry.client_type, ...settingsOf(entry) }
        : null,
    };
  }
}

// What the client settings read as, under the script's own names.
function settingsOf(e: ReturnType<typeof findClient>) {
  const connected = e?.linked_device_info as Obj | undefined;
  return {
    isolation: e?.enable_isolation,
    mesh: e?.client_mesh,
    link: e?.link_priority,
    connected: connected
      ? { device_id: connected.device_id, connection_type: connected.connection_type }
      : null,
  };
}

// The read-only step: counts, MAC format, the clients, a free IP.
function shapeOf(ctx: ClientsContext, targetsFile: string, print: (l: string) => void): Obj {
  const patterns = [...new Set(ctx.clients.map((c) => macPattern(c.mac)))];
  const offline = ctx.clients.filter((c) => c.online === false);
  // Offline first, so their indexes do not move when a device comes or goes online.
  const targets: Target[] = [...offline, ...ctx.clients.filter((c) => c.online === true)].map(
    (c, i) => ({
      index: i,
      mac: c.mac,
      masked: maskMac(c.mac),
      nameB64: c.name ?? "",
      name: unb64(c.name),
      clientType: c.client_type ?? null,
      blocked: ctx.blocked.some((b) => macKey(b.mac) === macKey(c.mac)),
      online: c.online === true,
    }),
  );
  // Full MACs, git-ignored (data/), never printed.
  writeFileSync(targetsFile, `${JSON.stringify(targets, null, 2)}\n`);

  const throwaway = macKey(THROWAWAY_MAC);
  const present =
    ctx.clients.some((c) => macKey(c.mac) === throwaway) ||
    ctx.reservations.some((r) => macKey(r.mac) === throwaway) ||
    ctx.blocked.some((b) => macKey(b.mac) === throwaway);
  const counts = {
    clients: ctx.clients.length,
    offline: offline.length,
    blocked: ctx.blocked.length,
    reservations: ctx.reservations.length,
    reservationsMax: ctx.reservationsMax,
    blockedMax: ctx.blockedMax,
  };
  const free = suggestFreeIp(ctx);

  print(`MAC format (clients): ${patterns.join(", ") || "none"}`);
  print(`counts: ${JSON.stringify(counts)}`);
  print(`${THROWAWAY_MAC} already present: ${present ? "YES (do not add it again)" : "no"}`);
  print(`suggested free IP for the reservation steps: ${free ?? "none found"}`);
  print("offline clients (use the index as --target):");
  const line = (t: Target) => {
    const note = t.blocked
      ? "  [already blocked: not usable]"
      : t.nameB64 === ""
        ? "  [no name: not usable]"
        : "";
    print(`  ${t.index}: ${t.name || "(no name)"}  ${t.masked}  ${t.clientType ?? "-"}${note}`);
  };
  targets.filter((t) => !t.online).forEach(line);
  print("online clients (for the Device Isolation, Mesh Technology and connection steps):");
  targets.filter((t) => t.online).forEach(line);
  return {
    macPatterns: patterns,
    counts,
    throwawayPresent: present,
    suggestedIp: free,
    offline: targets.filter((t) => !t.online).map(summaryOf),
    online: targets.filter((t) => t.online).map(summaryOf),
  };
}

const summaryOf = (t: Target) => ({
  index: t.index,
  masked: t.masked,
  name: t.name,
  clientType: t.clientType,
});

// An in-pool address that is not the Deco's, reserved, leased or online.
function suggestFreeIp(ctx: ClientsContext): string | null {
  if (!ctx.lan || !ctx.pool) return null;
  const end = ipv4ToInt(ctx.pool.end);
  const start = ipv4ToInt(ctx.pool.start);
  if (end === null || start === null) return null;
  const decoIps = new Set([...ctx.guard.nodes.ips, ...ctx.guard.gateways]);
  // The throwaway's own current address is not a different one for its edit.
  const mine = ctx.reservations.find((r) => macKey(r.mac) === macKey(THROWAWAY_MAC))?.ip;
  for (let n = end; n >= start; n--) {
    const ip = intToIpv4(n);
    if (ip === mine) continue;
    const why = checkReservationIp({
      ip,
      mac: macKey(THROWAWAY_MAC),
      lan: ctx.lan,
      pool: ctx.pool,
      leases: ctx.leases,
      reserved: ctx.reservations,
      inUse: ctx.clients.flatMap((c) => (c.online && c.ip ? [{ mac: c.mac, ip: c.ip }] : [])),
      decoIps,
    });
    if (!why) return ip;
  }
  return null;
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
    console.log("live:clients-verify talks to the real Deco: set DECO_MODE=live. Refusing to run.");
    process.exitCode = 2;
    return;
  }
  claimLiveDb(env);
  const db = openDb(env.DATA_DIR, env.MIGRATIONS_DIR, dbFileFor("live"));
  try {
    const { exitCode } = await runClientsVerify({
      env,
      db,
      step: arg("--step"),
      ip: arg("--ip"),
      target: arg("--target"),
      name: arg("--name"),
      type: arg("--type"),
      mac: arg("--mac"),
      confirm: arg("--confirm"),
      link: arg("--link"),
      dryRun: args.includes("--dry-run"),
      leaveFlagged: args.includes("--leave-flagged"),
      outDir: join(env.DATA_DIR, "clients-verify"),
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
