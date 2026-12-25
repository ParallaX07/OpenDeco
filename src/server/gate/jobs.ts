// The write gate. Every router write goes through submit(): serialized (one job
// at a time, and never beside another process's job), snapshots of every
// affected read saved before, send with a ticket, read back, verify, audit.
// Jobs persist in write_jobs; after a restart resume() verifies any job that
// was already sending.
//
//   queued -> snapshotting -> sending -> router_busy (countdown) -> verifying
//          -> done | restored | failed
//
// Right after the write is acknowledged the gate reads back once on the same
// link (no wait). A mismatch on a non-disruptive write is restored at once, on
// that link, once (restored, or failed if that does not verify), unless the
// read-back still equals the snapshot (not applied: nothing to restore). A
// disruptive mismatch, a restore that fails, or a job that was sent and never
// verified stops all writes. The lock (cached reads) is held until the control
// port has closed and reopened, or a never-closed cutoff passes.
//
// Before sending, every read in the write's registry `snapshotReads` (plus the
// verify read) is saved to `snapshots`. After a restart, resume() only
// verifies: a mismatch there stops writes and never sends a restore.
//
// One job per user change, even when it takes several requests (IPv6 on the M4:
// `{enable_ipv6, wan}` then `{enable_ipv6, wan, lan}`, docs/protocol/ipv6.md). One
// snapshot before; request 2 goes on the same link right after request 1's ACK, as
// the app does (Deco app 3.10.795, no wait between); verify after the last. Where the app
// only reports an error on request 2, the gate does better:
// a job left part-way (request 1 acknowledged, a later one failed or never sent, or
// a restart in between) is a failed disruptive write, and the snapshot is sent back
// at once as its rollback; writes stop if that fails too.
//
// Every automatic revert is checked: once it is done, the connectivity check must
// pass, else writes stop.

import type { Db } from "../db/client.ts";
import type { WriteJobState } from "../db/schema.ts";
import { PortRefusedError, type RouterPort, type WriteBody } from "../deco/port.ts";
import { getEntry } from "../deco/registry.ts";
import {
  SingleLoginEndedError,
  SessionRefusedError,
  SessionUnavailableError,
  failedBeforeSending,
  type DecoSession,
} from "../deco/session.ts";
import type { ConnectivityResult } from "../../shared/schemas/connectivity.ts";
import { mintGateTicket } from "../deco/ticket.ts";
import { limits } from "../limits.ts";
import { log, redact } from "../log.ts";
import { snapshotsRepo } from "../repos/snapshotsRepo.ts";
import { auditRepo } from "../repos/auditRepo.ts";
import { writeJobsRepo, type WriteJobPatch, type WriteJobRow } from "../repos/writeJobsRepo.ts";
import { writeAudit } from "./audit.ts";
import {
  createRollback,
  LAN_LATE_WRITES,
  PPPOE_LOGIN_EXPIRED,
  PPPOE_LOGIN_REVERTED,
  rollbackWindows,
  sentTooLongAgo,
  unconfirmedChange,
  sentPppoeLogin,
  type RollbackReason,
} from "./rollback.ts";
import { LockoutTimeoutError, type Lockout } from "./lockout.ts";
import { bandChannels, KEPT_CHANNELS, keptChannels } from "../../shared/schemas/optimization.ts";
import { optimizationStore, scanGuard, scanProblem, useScan } from "./optimizationStore.ts";
import { GateRefusedError, checkPolicy, policyRepo, type WritesStopped } from "./policy.ts";
import { buildRestoreBody, isEnvelope } from "./restore.ts";
import { stripPasswords, stripSnapshotSecrets } from "./snapshotSecrets.ts";
import { IPV4_SHAPE_GRADES, checkIpv4State, ipv4SkipsPrecondition } from "./ipv4Body.ts";
import { markStateChecked } from "./stateMark.ts";
import { IPV6_NO_AUTO_ON, ipv6RestoreSetsOn, ipv6RevertTurnsOn } from "./ipv6Body.ts";
import { checkWanPortState } from "./wanAdvancedBody.ts";
import { clientListResultSchema, lanIpResultSchema } from "../../shared/schemas/routerReads.ts";
import {
  DHCP_POOL_REFUSAL,
  LAN_SHAPE_GRADES,
  checkLanState,
  dhcpInNetworkProblem,
  dhcpShapesAgainst,
  isDerivedLanPath,
  type HostNet,
} from "./lanBody.ts";
import { RE_ENTER_PASSWORD, pppoeBefore, pppoeProblem, type PppoeBefore } from "./pppoeCheck.ts";
import {
  SCHEDULE_SHAPE_GRADES,
  ledUnverifiedKeys,
  scheduleShape,
  nicknameProblem,
} from "./nodeBody.ts";
import {
  CLIENT_SHAPE_GRADES,
  COULD_NOT_VERIFY,
  REMOVE_UNPROVEN,
  absentIsFine,
  checkClientState,
  isolationListProblem,
  priorityLapsed,
  classifyClient,
  removeStateProblem,
  removeTargets,
  PRIORITY_ON_MEANWHILE,
  priorityRestoreNote,
  undoDropsPriority,
} from "./clientBody.ts";
import {
  bandwidthRevertTurnsOn,
  bandwidthShapeProblem,
  bandwidthStateProblem,
  bandwidthUndoCompares,
  QOS_NO_AUTO_ON,
} from "./qosBody.ts";
import { MAIN_REBOOT_REASON, REBOOT_UNPROVEN } from "../../shared/schemas/nodes.ts";
import { deviceListResultSchema } from "../../shared/schemas/deviceList.ts";
import { ECO_SHAPE_GRADES, ecoShape } from "./ecoBody.ts";
import {
  WIFI_SCHEDULE_SHAPE_GRADES,
  scheduleWindowProblem,
  wifiScheduleShape,
  wiredToMainProblem,
} from "./wifiScheduleBody.ts";
import { WPS_SHAPE_GRADES, checkWpsState, wpsShape, wpsVerifyProblem } from "./wpsBody.ts";
import {
  WIRELESS_SHAPE_GRADES,
  hostSwitches,
  guestLimitSideChanges,
  checkWirelessState,
  classifyWirelessParams,
  wirelessUndoParams,
} from "./wirelessBody.ts";
import {
  getPath,
  leafPaths,
  mismatches,
  otherWifiChanges,
  pickPaths,
  sameAt,
  sameValue,
} from "./verify.ts";
import { decoIps, replying, watchPings, type Ping } from "./pingWatch.ts";

// restore_json: {"body", "lead"?, "write"?} (`lead`: requests sent before `body`, in
// order; `write` names the write that sends them when it is not the job's own). Rows
// from before the wrapper hold the bare body.
// Areas whose writes the Deco applies after it answers (see limits.lanReadbackSettleMs).
const LATE_APPLY_AREAS: ReadonlySet<string> = new Set(["nat", "ddns", "routes", "lan"]);
// A WAN or IPv6 change can still land for minutes after its read-back showed the old values.
const WAN_AREAS: ReadonlySet<string> = new Set(["wan", "ipv6", "mac-clone", "iptv", "wan-port"]);
// The audit row that says the check after a job's revert ran and its owed stop was set.
const REVERT_CHECKED = "rollback: checked after the revert";

export function parseRestore(json: string | null): {
  body?: WriteBody;
  lead?: WriteBody[];
  write?: string;
} {
  if (!json) return {};
  const v = JSON.parse(json) as {
    body?: WriteBody;
    lead?: WriteBody[];
    write?: string;
  } & Partial<WriteBody>;
  if (!v.body) return { body: v as WriteBody };
  return { body: v.body, write: v.write, ...(v.lead?.length ? { lead: v.lead } : {}) };
}

// Every request of a job, in order: the lead requests, then request_json.
const requestsOf = (job: WriteJobRow): WriteBody[] => [
  ...(job.leadJson ? (JSON.parse(job.leadJson) as WriteBody[]) : []),
  JSON.parse(job.requestJson) as WriteBody,
];

export type WriteSpec = {
  area: string;
  // Registry name of the write, and of the read used for verify (it is
  // snapshotted along with the write's registry snapshotReads).
  write: string;
  read: string;
  body: WriteBody;
  // Requests sent before `body`, in order, inside this same job (the M4's two-request
  // IPv6 change). Each passes the same policy checks as `body`; `body` is the last
  // request and the one verified. A failure after the first was acknowledged sends the
  // snapshot back at once (rollback writes) or stops writes.
  leadRequests?: WriteBody[];
  // Changed-field paths (empty only for a registry `effect: "reboot"` write). Each is compared with the same path
  // in body.params unless `expected` gives the value (e.g. base64 text).
  paths: string[];
  expected?: Record<string, unknown>;
  // A caller can only raise this: the registry's `disruptive` always applies.
  // Disruptive writes are never restored automatically (mismatch stops writes).
  disruptive?: boolean;
  // Builds the body that puts the snapshot value back. Required unless disruptive.
  // An array is several requests, sent in order inside one job (the last is verified).
  restore?: (snapshot: unknown) => WriteBody | WriteBody[];
  // Registry name of the write that sends the restore body, when it is not the
  // job's own (block is undone by unblock, an add by a remove). It must be a
  // write of the same area. Default: the job's own write.
  restoreWrite?: string;
  // Stop all writes whenever this job ends failed, whatever the reason (even a
  // send that never left). For a job that is itself a restore.
  stopOnFailure?: boolean;
  // Precondition: the gate's fresh snapshot of `read` must deep-equal `value`
  // (checked after the snapshots, before anything is sent). Otherwise the job
  // ends failed with nothing sent. `read` is snapshotted even when it is not
  // one of the write's own reads.
  expectedBefore?: { read: string; value: unknown };
  // Typed confirmation word for an enabled guarded write (registry confirmWord).
  confirm?: string;
  // Precondition on a few keys only: in the gate's fresh snapshot of `read`,
  // each path must equal its value (checked with expectedBefore, before
  // anything is sent). For a job that builds on an earlier one: its verified
  // keys must still hold. `read` is snapshotted even when it is not one of the
  // write's own reads.
  // `ifReported` paths are held only when the fresh read reports them (an off write
  // may make some Decos drop them).
  expectedPaths?: {
    read: string;
    values: Record<string, unknown>;
    ifReported?: Record<string, unknown>;
  };
  // The write may add keys the snapshot lacks (IPv6 off -> on). Without it a
  // changed path missing from the snapshot refuses the job, so a typo cannot
  // pass as "verified".
  allowNewKeys?: boolean;
  // Extra check on the first read-back after the path compare passes: returns
  // why it failed, or null. For lists, where the router assigns ids and the
  // changed field has no stable path. A failure is handled like a mismatch.
  verify?: (current: unknown) => string | null;
  // WIRELESS_SET: what it set is never put back, even when the main network's switches moved.
  noPutBack?: boolean;
  // Appended to the error when this job ends failed (what state the Deco is in).
  failureNote?: string;
  // A further check on one fresh read, after the snapshots and before anything is sent: why
  // nothing may be sent, or null. It can only refuse. `read` is snapshotted like the others.
  precondition?: { read: string; check: (value: unknown) => string | null };
  // An undo only: true when the gate's fresh snapshot of `read` shows there is nothing to put
  // back, so the job ends done with nothing sent. Set by the gate only.
  nothingToSend?: (value: unknown) => boolean;
  // The job that sends a rollback restore: names the job it undoes. Set by the
  // gate only; a restore is never watched itself.
  rollbackOf?: number;
  // The user accepted untested settings for this change: its
  // IPV6_SET body shapes below m4-verified are let through, with the typed word. Only
  // IPV6_SET in the "ipv6" area may carry it (the policy refuses it anywhere else); the
  // job's own undo carries it too. Never the entry grade, the guarded tier or the word.
  acceptUnverified?: boolean;
};

export type GateDeps = {
  db: Db;
  // Which Deco the data belongs to; jobs and restores never cross modes.
  mode: "fake" | "live";
  // The raw port, not the cached one: the gate must see the router itself.
  port: RouterPort;
  // `retarget`: LAN_IP_SET moves the Deco's address; the gate tells the session where to look
  // for it once the write (or its undo) was sent.
  session: Pick<DecoSession, "status" | "probeReachable"> &
    Partial<Pick<DecoSession, "retarget" | "currentHost">>;
  // The panel host's own IPv4 networks (address, mask, interface). The LAN IP and DHCP checks need
  // them (the host must be able to reach the Deco at the new address); without it those writes
  // are refused.
  hostNets?: () => HostNet[];
  // The panel host's own MAC addresses. Turning the Wi-Fi Schedule on needs them (the host must
  // be a wired client of the main Deco); without them it is refused.
  hostMacs?: () => string[];
  lockout: Lockout;
  // One ping from the panel host, for the reboot and Optimize watches (wiring supplies the
  // connectivity probe's). Without it they go by the node list alone.
  ping?: Ping;
  // DECO_WRITES, read on every submit.
  enabledAreas: readonly string[];
  // Lets writes below m4-verified through. Only scripts/live/ builds a gate
  // with this on (a test scans src/ for it); the app's gate never does.
  allowUnverified?: boolean;
  // Tests only: guarded opcodes treated as enabled, instead of ENABLED_GUARDED
  // (a test scans src/ for this name). The port and session ignore it.
  enabledGuarded?: ReadonlySet<number>;
  // The canary only: hold the lock for the whole window when the port never
  // closes, instead of ending at lockNeverClosedCutoffMs.
  holdFullWhenNeverClosed?: boolean;
  now?: () => number;
  // The connectivity check a rollback runs after a watched write (wiring
  // supplies it). Without it the countdown runs and nothing is checked, and every
  // revert counts as "line not back", so writes stop after each one.
  // `freshLogin`: the read of INTERNET_GET may log in again (one guarded login: the
  // session never retries a failed one and honours the login lock); otherwise it uses
  // the existing link only.
  connectivityCheck?: (opts?: { freshLogin?: boolean }) => Promise<ConnectivityResult>;
  // Set while a speed test saturates the line: a watched write is not started then.
  lineLoad?: { active(): boolean };
  // A job (undo jobs included) ended: the reads it affects may have changed.
  onJobEnd?: (reads: string[]) => void;
};

export type Submitted = { jobId: number; finished: Promise<WriteJobRow> };

export type Gate = {
  // Policy-checks, queues and runs the job. Throws GateRefusedError (nothing
  // queued) when a policy check fails or another gate has a job in flight.
  submit(spec: WriteSpec): Submitted;
  // Throws GateRefusedError when the policy would refuse `spec` (grade, shape,
  // word, area), without queueing anything. For a change that needs several
  // jobs: check them all before the first is sent.
  check(spec: WriteSpec): void;
  // Throws GateRefusedError when a write in `area` would be refused now (area
  // off, writes stopped), so a feature can refuse before it reads the router.
  // submit() checks again.
  preflight(area: string): void;
  // Startup: verify jobs a restart interrupted (never restores). Returns when
  // they are done.
  resume(): Promise<void>;
  // Resolves when every queued job is done and the post-write lock hold has
  // ended (the port reopened, or the cutoff or window passed). Never rejects.
  settled(): Promise<void>;
  // After an interrupt: every later submit is refused; only the gate's own undo jobs
  // still go out. There is no way back (the process is ending).
  drain(): void;
  // A reboot or Optimize is queued or watched: its watch outlasts the post-write lockout, and the
  // app's reads must not log in meanwhile.
  holdsReads(): boolean;
  // An undo is queued or running, or its line check (and late-landing watch) is not over.
  undoing(): boolean;
  // Why a speed test must not start now (a job in flight or a rollback window open), or null.
  busy(): string | null;
  // Ids of the jobs this gate created (undo jobs included); never another process's.
  createdIds(): ReadonlySet<number>;
  writesStopped(): WritesStopped | undefined;
  clearWritesStopped(): void;
  // Keep Changes / Revert on a job whose rollback is pending. Undefined when it
  // is not pending (already kept, reverted or never watched). A revert that would turn
  // IPv6 on (the change turned it off) throws GateRefusedError("unconfirmed") unless
  // `confirm` is the IPv6 word, given after a warning that names the 19 Dec 2026 outage.
  // A LAN IP / DHCP change is refused (lan_not_settled, lan_changed) until the Deco's late apply
  // window has passed and a re-read still shows what was written.
  keepChanges(jobId: number): Promise<WriteJobRow | undefined>;
  // `pressed`: a person asked for this Revert (never set by a timer, a script's cleanup or boot).
  revertChanges(
    jobId: number,
    opts?: { confirm?: string; pressed?: boolean },
  ): Promise<WriteJobRow | undefined>;
  // Whether reverting this job would turn QoS back on: only a pressed Revert does that.
  revertTurnsQosOn(job: WriteJobRow): boolean;
  // Whether reverting this job would turn IPv6 on (the UI asks for the confirm first).
  revertTurnsIpv6On(job: WriteJobRow): boolean;
  // How many jobs still hold an unstripped body (a PPPoE password) in memory. Zero once
  // every job has ended, whatever its outcome (tests check it).
  heldSecretBodies(): number;
  // Stops the rollback timers and check loops. A script calls it before it closes the database.
  dispose(): void;
};

const RESUME_STATES: WriteJobState[] = ["sending", "router_busy", "verifying"];
const NEVER_SENT: WriteJobState[] = ["queued", "snapshotting"];

// The Deco answered with error_code != 0. Matched by name: only session.ts may
// import the transport (confinement test).
const rejectedByRouter = (err: unknown) =>
  err instanceof Error && err.name === "RouterRejectedError";

const notSent = (err: unknown) => err instanceof PortRefusedError || failedBeforeSending(err);

// Waiting for the port cannot help when the session will not log in again.
// Session states waiting can never clear.
const FATAL_STATES: readonly string[] = [
  "login_locked",
  "host_key_changed",
  "not_configured",
  "tls_only",
];
const fatalWait = (err: unknown) =>
  err instanceof SingleLoginEndedError ||
  (err instanceof SessionUnavailableError && FATAL_STATES.includes(err.state));

// Nothing was sent and the link may come back. A refusal (the port's, the session's) stays.
const waitingClears = (err: unknown) =>
  notSent(err) &&
  !(err instanceof PortRefusedError) &&
  !(err instanceof SessionRefusedError) &&
  !fatalWait(err);

// The Deco's -3501 on a client write is "bandwidth unset": priority before QoS is set up.
const jobErrorText = (job: Pick<WriteJobRow, "name">, err: unknown) =>
  job.name === "CLIENT_LIST_SET" &&
  rejectedByRouter(err) &&
  (err as { errorCode?: number }).errorCode === -3501
    ? "the Deco says the QoS bandwidth is not set: set it in QoS first (error -3501)"
    : errorText(err);
const errorText = (err: unknown) =>
  redact(err instanceof Error ? `${err.name}: ${err.message}` : err).slice(
    0,
    limits.jobErrorMaxChars,
  );

export function createGate(deps: GateDeps): Gate {
  const { db, port, lockout, session } = deps;
  const now = deps.now ?? Date.now;
  // Jobs this gate runs. Any other job in flight belongs to another process.
  const owned = new Set<number>();
  // A queued or watched reboot or Wi-Fi optimization: no other write until it has settled.
  let soleJob: { id: number; doing: string } | null = null;
  // Work that follows a revert or a late-landing watch (the connectivity check, the watch's reads)
  // after the job rows are final: a speed test must not start during it either.
  let tailWork = 0;
  let tail: Promise<unknown> = Promise.resolve();
  // Optimize jobs: the scan's `optimize_time` (s). Memory is enough: a restart never resumes
  // the watch (the job fails and stops writes).
  const optimizeSeconds = new Map<number, number>();
  // Watched jobs that are done and wait for the lockout to clear.
  const toBegin = new Set<number>();
  // Set when the job just run sent an IPV6_SET: the hold after it is the short one.
  let ipv6JustSent = false;
  const reachable = () => session.probeReachable();
  const enqueue = <T>(task: () => Promise<T>): Promise<T> => {
    const run = tail.then(task);
    // The next job starts only once the port is back (or the cutoff passed).
    tail = run
      .catch(() => undefined)
      .then(() => {
        // An IPV6_SET (a change or its undo) may have cut the line: its check must start
        // soon, so a port that never closed ends the hold at the cutoff (still one
        // connect-only probe per lockedPortProbeGapMs), never the full window.
        const full = deps.holdFullWhenNeverClosed && !ipv6JustSent;
        ipv6JustSent = false;
        return lockout.settle(reachable, { holdFullWhenNeverClosed: full });
      })
      .catch((err) => log.warn(`lock hold ended with an error: ${errorText(err)}`))
      .then(() => {
        const ids = [...toBegin];
        toBegin.clear();
        for (const id of ids) rollback.begin(id);
      })
      .catch((err) => log.error(`starting a rollback failed: ${errorText(err)}`));
    return run;
  };

  // In memory only: a hash of the PPPoE account before a write (never stored).
  const pppoeGuards = new Map<number, PppoeBefore>();
  // Every job this gate created (its undo jobs included), for a live script's own bookkeeping.
  const created = new Set<number>();
  // Jobs whose undo is made after a restart, when the user may have changed settings since.
  const afterRestart = new Set<number>();
  // Jobs whose Revert the user confirmed with the IPV6_SET word (while it is sent).
  const confirmedOn = new Set<number>();
  // The bodies to send for a job whose stored copy had a PPPoE password taken out
  // (user_info.password never reaches SQLite). Memory only, dropped once sent; a
  // restart never sends a job again, it only verifies it.
  const sendBodies = new Map<number, WriteBody[]>();
  // WIRELESS_SET: the Wi-Fi passwords the read-back must show, and the params sent (to put a
  // guest or IoT change back). Memory only, like sendBodies.
  const wifiSecrets = new Map<number, Record<string, unknown>>();
  const wifiSent = new Map<number, Record<string, unknown>>();
  // IPV4_SET: the params that passed checkIpv4State, marked on the ticket send() mints.
  const ipv4Checked = new Map<number, unknown>();
  // Set by drain(): only internal (undo) jobs are accepted from then on.
  let draining = false;
  // Undo jobs queued and not finished: no other write is sent before them.
  let undosOwed = 0;

  const update = (id: number, patch: WriteJobPatch) => writeJobsRepo.update(db, id, patch, now());

  // Sends the snapshot back as its own gated job (same write, or its
  // restoreWrite), disruptive so that a restore that does not verify stops
  // writes. Refused (nothing sent) unless the Deco is the one the snapshot is
  // from, and unless the changed fields still hold what the write set. Only an
  // explicit user Revert may turn IPv6 back on (gate.revertChanges asks for the word).
  async function sendRollback(
    job: WriteJobRow,
    reason: RollbackReason,
    // Set: writes stop with this reason once the undo has run (whatever its outcome).
    stopAfterIn?: string,
  ): Promise<void> {
    // An IPV6_SET that sent its own PPPoE login and was not kept: whatever the reason
    // (failed check, timeout, Revert, part-way, no verify, boot), writes stop once its undo
    // has run, so the same credentials are never resent before the user checks them.
    const login = sentPppoeLogin(job);
    const stopAfter = login
      ? `${PPPOE_LOGIN_REVERTED}${stopAfterIn ? ` (${stopAfterIn})` : ""}`
      : stopAfterIn;
    const snap = job.snapshotId === null ? undefined : snapshotsRepo.get(db, job.snapshotId);
    // Firmware and host key are compared in execute(), after the undo job's own
    // fresh reads have logged in (the session has no firmware before that).
    if (!job.restoreJson || !snap || job.mode !== deps.mode) {
      throw new Error("the snapshot is from another Deco, or there is none");
    }
    const forward = JSON.parse(job.requestJson) as WriteBody;
    // The user typed the IPV6_SET word for this Revert: the only undo that may turn IPv6 on.
    const confirmed = reason === "user" && confirmedOn.has(job.id);
    if (job.name === "IPV6_SET" && !confirmed && ipv6RevertTurnsOn(forward.params, snap.json)) {
      throw new Error(IPV6_NO_AUTO_ON);
    }
    if (
      !confirmed &&
      job.name === "BANDWIDTH_SET" &&
      bandwidthRevertTurnsOn(forward.params, snap.json)
    ) {
      throw new Error(QOS_NO_AUTO_ON);
    }
    const { body, lead, write } = parseRestore(job.restoreJson);
    if (!body) throw new Error("nothing to restore");
    // Verified after the undo: every leaf of the restore body, at its snapshot
    // value (so Manual DNS comes back with its servers).
    // (The DHCP restore echoes gateway and ip_amount_in_use: they follow the Deco, never compared.)
    const compared = (p: string) =>
      !isDerivedLanPath(job.name, p) &&
      (job.name !== "BANDWIDTH_SET" || bandwidthUndoCompares(p, snap.json));
    const before = pickPaths(snap.json, leafPaths(body.params).filter(compared));
    const paths = Object.keys(before).filter((p) => before[p] !== undefined);
    if (paths.length === 0) throw new Error("nothing to restore");
    // The undo may only run while nothing else changed: every field the restore
    // body names must still hold its snapshot value, and the changed fields
    // what the write set. ISP-assigned values are not a setting: a restore that
    // names them (Manual DNS) while the write left auto DNS on is not held to them.
    // MAC Clone and VLAN are replaced as a whole by some firmware: what the write did not name
    // (the mode and MAC an off write drops, the port map) is not held, only what it set.
    const written = new Set(JSON.parse(job.pathsJson) as string[]);
    const skip =
      job.name === "IPV4_SET"
        ? ipv4SkipsPrecondition(forward.params)
        : job.name === "MAC_CLONE_SET" || job.name === "VLAN_SET"
          ? (p: string) => !written.has(p)
          : // an "auto" write likely resets fixed_wan_port to -1: only the type is held
            job.name === "FIXED_WAN_PORT_SET"
            ? (p: string) => p !== "type"
            : () => false;
    const held: Record<string, unknown> = {};
    for (const p of leafPaths(body.params)) {
      const v = getPath(snap.json, p);
      if (v !== undefined && !skip(p) && compared(p)) held[p] = v;
    }
    // MAC Clone turned on from off: the undo must not wipe a MAC the app set during
    // the watch, so the forward write's mode and MAC are held when the read reports them.
    const ifReported: Record<string, unknown> = {};
    if (job.name === "MAC_CLONE_SET") {
      const fwd = forward.params as Record<string, unknown>;
      if (fwd.enable === true) {
        for (const k of ["clone_mode", "mac"]) if (fwd[k] !== undefined) ifReported[k] = fwd[k];
      }
    }
    // What the write set. A job left part-way only got its first requests through:
    // those must hold (at least request 1, even when a restart lost the count), the
    // fields only a later request names may be either value.
    let set = JSON.parse(job.expectedJson) as Record<string, unknown>;
    if (reason === "partial") {
      set = {};
      for (const r of requestsOf(job).slice(0, Math.max(1, job.requestsSent))) {
        // PPPoE credentials are never compared (the read may hide or re-encode them).
        const sent = leafPaths(r.params).filter((p) => !p.includes("user_info."));
        Object.assign(set, pickPaths(r.params, sent));
      }
      for (const p of written) if (!(p in set)) delete held[p];
    } else if (reason === "verify_failed" || reason === "unverified") {
      // The read-back already differs from what the write set: the written fields may
      // hold anything; what the write did not name must still be at its snapshot value.
      set = {};
      for (const p of written) delete held[p];
    }
    // A change nobody could confirm (no read-back, or a mismatch found after a restart): each
    // written field must be the old value or the one the write set. Anything else was set by
    // someone else and is never overwritten.
    const settled = [...written].filter((p) => !isDerivedLanPath(job.name, p) && !skip(p));
    // `also`: other values each field may hold (what was sent, what the read-back showed).
    const neitherOldNorOurs = (fresh: unknown, ...also: Record<string, unknown>[]) => {
      const ours = [JSON.parse(job.expectedJson) as Record<string, unknown>, ...also];
      const off = settled.filter((p) => {
        const got = getPath(fresh, p);
        const old = getPath(snap.json, p);
        if (got === undefined && old === undefined) return false;
        return !sameAt(p, got, old) && !ours.some((o) => p in o && sameAt(p, got, o[p]));
      });
      return off.length === 0
        ? null
        : `${job.readName} holds a value this change did not set (${off.map((p) => p.replace(/\[([^=\]]+)=[^\]]*\]/g, "[$1]")).join(", ")}): someone else changed it, so it is not overwritten; check it in the Deco app`;
    };
    // Already as before. Never judged so for a late-applying write, which may still land.
    const alreadyBack = (fresh: unknown) =>
      [...settled, ...paths].every((p) => sameAt(p, getPath(fresh, p), getPath(snap.json, p)));
    // An undo that only turns IPv6 off goes the safe way whatever else changed (an
    // outage, the app): it needs only IPv6 to be on, never the other fields to hold.
    const offOnly =
      job.name === "IPV6_SET" &&
      !lead?.length &&
      Object.keys(body.params).length === 1 &&
      body.params.enable_ipv6 === false;
    const values: Record<string, unknown> = offOnly ? { enable_ipv6: true } : { ...held, ...set };
    // An automatic undo whose body carries enable_ipv6: true may only run while the
    // Deco reports IPv6 on: judged by the undo's own fresh read, whatever the reason,
    // so it can never be the request that turns IPv6 on (else nothing is sent, writes stop).
    if (!confirmed && ipv6RestoreSetsOn(write ?? job.name, body, lead)) {
      values.enable_ipv6 = true;
    }
    // The same for QoS: an unpressed undo carrying enable: true may only run while the undo's
    // own fresh read shows QoS on. Judged by the precondition, which says why.
    const onlyWhileQosOn =
      !confirmed &&
      job.name === "BANDWIDTH_SET" &&
      (body.params as { enable?: unknown }).enable === true;
    let qosLeftOff = false;
    const precondition = (fresh: unknown) => {
      if (onlyWhileQosOn && getPath(fresh, "enable") !== true) {
        qosLeftOff = true;
        return QOS_NO_AUTO_ON;
      }
      // Turning IPv6 off is the safe way whatever else reads differently.
      if (offOnly) return null;
      if (reason === "unverified") return neitherOldNorOurs(fresh);
      // Made after a restart: a value set in the Deco app since is never overwritten.
      if (afterRestart.has(job.id) && (reason === "partial" || reason === "verify_failed")) {
        const seen = auditRepo.lastAfter(db, job.id, "mismatch") ?? {};
        return neitherOldNorOurs(fresh, set, seen);
      }
      return null;
    };
    const writeName = write ?? job.name;
    const { jobId, finished } = submitSpec(
      {
        area: job.area,
        write: writeName,
        read: job.readName,
        body,
        ...(lead && { leadRequests: lead }),
        paths,
        expected: before,
        disruptive: true,
        allowNewKeys: true,
        confirm: getEntry(writeName)?.confirmWord,
        expectedPaths: { read: job.readName, values, ifReported },
        precondition: { read: job.readName, check: precondition },
        ...(reason === "unverified" &&
          !LATE_APPLY_AREAS.has(job.area) && { nothingToSend: alreadyBack }),
        stopOnFailure: true,
        rollbackOf: job.id,
        ...(job.acceptUnverified && { acceptUnverified: true }),
        failureNote: `The revert (${reason}) failed; the Deco may still hold the changed settings`,
      },
      true,
    );
    undosOwed++;
    void finished.catch(() => undefined).finally(() => undosOwed--);
    writeJobsRepo.update(db, job.id, { rollbackJobId: jobId }, now());
    // Every revert is checked: once it is done and the lock has cleared (the queue's
    // own settle runs first), the line must be up, else writes stop. Appended to the
    // queue, so the next job waits for it; it never throws into the queue.
    checkAfterUndo(job, finished, stopAfter, login, () => qosLeftOff);
  }

  // Why writes stop after an undo. One that found nothing to send says so.
  function owedStop(undo: WriteJobRow | undefined, stopAfter: string | undefined) {
    return undo?.state === "done" && undo.firstSentAt === null
      ? stopAfter?.replace(/; its settings from before were (sent|put) back/, NOTHING_SENT_BACK)
      : stopAfter;
  }

  // Appended to the queue, so the next job waits for it; it never throws into the queue.
  function checkAfterUndo(
    job: WriteJobRow,
    finished: Promise<WriteJobRow>,
    stopAfter: string | undefined,
    login: boolean,
    qosLeftOff: () => boolean = () => false,
  ): void {
    tailWork++;
    tail = tail
      .then(async () => {
        const row = await finished.catch(() => undefined);
        if (row?.state === "done") {
          const bad = await lineStillDown(rollbackWindows(row.name, login).settleMs);
          if (bad && !policyRepo.stopped(db)) {
            stopWrites(row, `the line is not back after the revert of job ${job.id} (${bad})`);
          }
        } // else a failed revert has stopped writes already
        if (qosLeftOff()) {
          update(job.id, {
            rollbackState: "revert_failed",
            error: `the revert was not sent: ${QOS_NO_AUTO_ON}`,
          });
        }
        const owed = owedStop(row, stopAfter);
        const stopped = policyRepo.stopped(db);
        if (owed && !stopped) stopWrites(row ?? job, owed);
        // A reverted PPPoE login always names itself, whatever else stopped writes first.
        else if (login && stopped && !stopped.reason.startsWith(PPPOE_LOGIN_REVERTED)) {
          stopWrites(row ?? job, `${PPPOE_LOGIN_REVERTED}; ${stopped.reason}`);
        }
        audit(job, REVERT_CHECKED, {}, {});
        await watchLateLanding(job);
      })
      .catch((err) => log.error(`the check after a revert failed: ${errorText(err)}`))
      .finally(() => {
        tailWork--;
      });
  }

  // Null when the connectivity check passes (retried through the settle window).
  // No check wired: the revert cannot be confirmed, which counts as not back (so a
  // gate with no check stops writes after every revert). A check that could only not
  // read the Deco gets one more try with one fresh, guarded login before it counts.
  async function lineStillDown(settleMs: number): Promise<string | null> {
    const check = deps.connectivityCheck;
    if (!check) return "no connectivity check is wired";
    const passed = (r: ConnectivityResult | null) =>
      !!r?.ok && r.steps.every((s) => s.status !== "unknown");
    const t0 = now();
    for (;;) {
      let result: ConnectivityResult | null = null;
      try {
        result = await check();
      } catch {
        // could not ask: counts as not verified once the window is over
      }
      if (passed(result)) return null;
      if (now() - t0 >= settleMs) {
        if (result && !result.ok) return "the connectivity check fails";
        try {
          const fresh = await check({ freshLogin: true });
          if (passed(fresh)) return null;
          if (!fresh.ok) return "the connectivity check fails";
        } catch {
          // the login was refused or failed: never retried
        }
        return "it could not be checked";
      }
      await new Promise((resolve) => setTimeout(resolve, limits.rollbackCheckRetryMs));
    }
  }

  const NOTHING_SENT_BACK =
    "; the Deco already showed the settings from before, so nothing was sent: check the Deco app";

  // Why writes stop once the undo of a change that did not verify has run.
  const stopAfterUndo = (job: WriteJobRow, reason: string | null) =>
    reason === "verify_failed"
      ? `job ${job.id} did not verify (${job.error ?? "read-back mismatch"}); its settings from before were sent back`
      : reason === "unverified"
        ? `job ${job.id} could not be verified (${job.error ?? "no read-back"}); its settings from before were put back`
        : undefined;

  // A revert that was decided but proven never sent (the panel went down while its job was
  // queued or reading its snapshot, or before the job was made) is queued again, on the same
  // rules as a boot revert: within rollbackBootGraceMs of the decision, never turning IPv6 on,
  // same Deco and firmware. Where it may not go out: revert_failed, and writes stop.
  async function requeueRevert(id: number, undoMadeAt: number | undefined): Promise<void> {
    let job = writeJobsRepo.get(db, id)!;
    const decided = Math.min(job.rollbackDeadline ?? Infinity, undoMadeAt ?? job.updatedAt);
    // Kept on the row, so another restart counts the grace from the same moment.
    job = update(id, { rollbackDeadline: decided, rollbackJobId: null });
    const reason = job.rollbackReason as RollbackReason;
    afterRestart.add(id);
    const lost = (why: string) => {
      const failed = update(id, {
        rollbackState: "revert_failed",
        error: `${job.error ?? ""}; the revert was not sent: ${why}`.slice(
          0,
          limits.jobErrorMaxChars,
        ),
      });
      if (!policyRepo.stopped(db)) {
        stopWrites(failed, withLogin(failed, `the revert of job ${id} was not sent: ${why}`));
      }
    };
    if (now() - decided > limits.rollbackBootGraceMs) {
      return lost("the panel restarted too long after it was due");
    }
    audit(job, `rollback: reverting again after a restart (${reason})`, {}, {});
    try {
      await sendRollback(job, reason, stopAfterUndo(job, reason));
    } catch (err) {
      return lost(errorText(err));
    }
    const undoId = writeJobsRepo.get(db, id)!.rollbackJobId!;
    tail = tail.then(() => {
      if (writeJobsRepo.get(db, undoId)?.state === "failed") {
        update(id, { rollbackState: "revert_failed" });
      }
    });
  }

  // A watched write that failed after it reached the Deco: left part-way (a later
  // request failed or was never sent after request 1 was acknowledged, or a restart in
  // between), or every request went through and the read-back or PPPoE check failed
  // (verify_failed). Its snapshot is sent back at once as its rollback. Writes stop when
  // there is none, when it would turn IPv6 on, or when it cannot be queued (a restore
  // that fails stops them itself); after a verify_failed undo they stop anyway.
  async function revertPartway(job: WriteJobRow, reason: UndoReason): Promise<WriteJobRow> {
    const what = reason === "partial" ? "a write was left part-way" : "a write did not verify";
    if (!job.restoreJson || job.rollbackOf !== null) {
      stopWrites(job, withLogin(job, job.error ?? `${what} and has no restore`));
      return job;
    }
    let row = update(job.id, { rollbackState: "reverted", rollbackReason: reason });
    audit(row, `rollback: reverting (${reason})`, {}, {});
    try {
      await sendRollback(row, reason, stopAfterUndo(row, reason));
    } catch (err) {
      const why = errorText(err);
      row = update(row.id, {
        rollbackState: "revert_failed",
        error: `${row.error ?? ""}; the revert was not sent: ${why}`.slice(
          0,
          limits.jobErrorMaxChars,
        ),
      });
      if (!policyRepo.stopped(db)) stopWrites(row, withLogin(row, `${what}: ${why}`));
    }
    return writeJobsRepo.get(db, row.id)!;
  }

  const rollback = createRollback({
    db,
    now,
    check: deps.connectivityCheck,
    revert: sendRollback,
    mine: (j) => j.mode === deps.mode,
    onRevertFailed: (j, why) => {
      if (!policyRepo.stopped(db)) {
        stopWrites(j, withLogin(j, `the automatic revert could not be sent: ${why}`));
      }
    },
    onExpired: (j) => stopExpired(j),
  });

  // A change left on the Deco with no watch: writes stop until the user checks it. An earlier
  // stop is kept in the reason; one about a PPPoE login stays first.
  function stopExpired(job: WriteJobRow): void {
    const why = sentPppoeLogin(job) ? PPPOE_LOGIN_EXPIRED : unconfirmedChange(job);
    const earlier = policyRepo.stopped(db)?.reason;
    if (!earlier) stopWrites(job, why);
    else if (earlier.startsWith("an IPv6 PPPoE login")) stopWrites(job, `${earlier}; ${why}`);
    else stopWrites(job, `${why}; ${earlier}`);
  }

  function revertTurnsIpv6On(job: WriteJobRow): boolean {
    if (job.name !== "IPV6_SET" || job.snapshotId === null) return false;
    const snap = snapshotsRepo.get(db, job.snapshotId);
    return ipv6RevertTurnsOn((JSON.parse(job.requestJson) as WriteBody).params, snap?.json);
  }

  // The stop reason for a job that sent its own IPv6 PPPoE login (or the undo of one) names
  // that login first.
  const withLogin = (job: WriteJobRow, reason: string) => {
    if (reason.startsWith(PPPOE_LOGIN_REVERTED)) return reason;
    const forward = job.rollbackOf === null ? job : writeJobsRepo.get(db, job.rollbackOf);
    return sentPppoeLogin(forward ?? job) ? `${PPPOE_LOGIN_REVERTED}; ${reason}` : reason;
  };

  // The new address a LAN_IP_SET job moves the Deco to.
  const lanIpMoved = (job: WriteJobRow): string | undefined =>
    job.name === "LAN_IP_SET"
      ? ((JSON.parse(job.requestJson) as WriteBody).params as { lan_ip?: { ip?: string } }).lan_ip
          ?.ip
      : undefined;

  const stopWrites = (job: WriteJobRow, reason: string) => {
    policyRepo.stop(db, { reason, jobId: job.id, at: now() });
    log.error(`writes stopped after job ${job.id} (${job.name}): ${reason}`);
  };

  const snapshotValues = (job: WriteJobRow) => {
    const snap = job.snapshotId === null ? undefined : snapshotsRepo.get(db, job.snapshotId);
    const values = pickPaths(snap?.json, JSON.parse(job.pathsJson) as string[]);
    // A restore sends a lapsed priority as off, and is verified against off.
    if (job.name === "CLIENT_LIST_SET" && job.restoreAttempted) {
      const list = (snap?.json as { client_list?: { mac?: string }[] } | undefined)?.client_list;
      for (const path of Object.keys(values)) {
        const mac = /^client_list\.\[mac=(.+)\]\.enable_priority$/.exec(path)?.[1];
        if (mac && priorityLapsed(list?.find((c) => c.mac === mac))) values[path] = false;
      }
    }
    return values;
  };

  const audit = (
    job: WriteJobRow,
    result: string,
    before: Record<string, unknown>,
    after: Record<string, unknown>,
  ) => writeAudit(db, { jobId: job.id, opcode: job.opcode, before, after, result, at: now() });

  // Ends a job as failed. `current` is the last read-back, when there is one.
  function fail(
    job: WriteJobRow,
    err: unknown,
    opts: { stop?: boolean; current?: Record<string, unknown> } = {},
  ): WriteJobRow {
    const error = jobErrorText(job, err);
    const done = update(job.id, { state: "failed", error, busyUntil: null });
    audit(done, "failed", snapshotValues(done), opts.current ?? {});
    if (opts.stop) stopWrites(done, withLogin(done, error));
    return done;
  }

  // LAN_IP_SET (and its undo) re-address the Deco: tell the session where it answers next. The
  // old address is the LAN address the job's own fresh snapshot read; the session keeps it as the
  // fallback for a write the Deco never applied.
  async function retargetLan(job: WriteJobRow, write: string, body: WriteBody): Promise<void> {
    if (write !== "LAN_IP_SET" || !session.retarget || job.snapshotId === null) return;
    const from = (snapshotsRepo.get(db, job.snapshotId)?.json as { lan_ip?: { ip?: unknown } })
      ?.lan_ip?.ip;
    const to = (body.params as { lan_ip?: { ip?: unknown } }).lan_ip?.ip;
    if (typeof from === "string" && typeof to === "string") await session.retarget(from, to);
  }

  // Sends one write with a fresh ticket and starts the lock. Throws only when
  // nothing reached the router. Any other error means the Deco may or may not
  // have applied it, so the caller reads back: false then, true when acknowledged.
  async function send(
    job: WriteJobRow,
    body: WriteBody,
    existingLinkOnly = false,
    write = job.name,
  ): Promise<boolean> {
    const ticket = mintGateTicket({ area: job.area, jobId: job.id });
    if (ipv4Checked.has(job.id)) markStateChecked(ticket, ipv4Checked.get(job.id));
    const wasLocked = lockout.locked();
    lockout.start();
    try {
      await port.write(write, body, {
        ticket,
        allowUnverified: deps.allowUnverified,
        ...(job.acceptUnverified && { acceptUnverifiedShapes: true }),
        existingLinkOnly,
      });
      await retargetLan(job, write, body);
      return true;
    } catch (err) {
      // A reply with error_code != 0 means the Deco refused it: never a "done",
      // whatever a read-back shows, and no lockout follows.
      if (notSent(err) || rejectedByRouter(err)) {
        if (!wasLocked) lockout.clear();
        throw err;
      }
      log.warn(`write ${job.name} (job ${job.id}) ended with an error: ${errorText(err)}`);
      // Sent but not acknowledged: the Deco may already have moved.
      await retargetLan(job, write, body);
      return false;
    }
  }

  // After a PPPoE write: wait for the re-dial, then the username reads back as
  // it was, the hash of INTERNET_GET's account is unchanged and dial_status is
  // connected. Returns why not, or null. The account never retries; the status does.
  // "lost": the stored account changed (re-enter it in the Deco app); "down": the line
  // did not reconnect, or the account could not be re-read.
  async function checkPppoe(
    guard: PppoeBefore,
    readBack: unknown,
  ): Promise<{ kind: "lost" | "down"; why: string } | null> {
    await new Promise((resolve) => setTimeout(resolve, limits.wanPppoeSettleMs));
    let last = "the PPPoE account could not be re-read";
    // The job is not watched yet (its Keep countdown starts when it is done), so the whole
    // check ends by this time however the port behaves, and a needed revert still goes out.
    const until = now() + limits.wanPppoeCheckMaxMs;
    for (let i = 0; i < limits.wanPppoeCheckTries && (i === 0 || now() < until); i++) {
      try {
        const ipv4 = await readWhenOpen("IPV4_GET", until);
        const internet = await readWhenOpen("INTERNET_GET", until);
        const problem = pppoeProblem(guard, ipv4 ?? readBack, internet);
        if (!problem) return null;
        last = problem.why;
        if (problem.kind === "lost") return { kind: "lost", why: `PPPoE check failed: ${last}.` };
      } catch (err) {
        // Only an answer from the Deco uses up a try: readWhenOpen gave up for good.
        last = `the PPPoE account could not be re-read (${errorText(err)})`;
        break;
      }
      if (i < limits.wanPppoeCheckTries - 1) {
        await new Promise((resolve) => setTimeout(resolve, limits.wanPppoeCheckGapMs));
      }
    }
    return { kind: "down", why: `PPPoE check failed: ${last}.` };
  }

  const settleRadios = () =>
    new Promise((resolve) => setTimeout(resolve, limits.wifiReadbackSettleMs));
  // The port can shut while the radios settle: wait for it as the first read-back does.
  // undefined: it never answered.
  const readWireless = async (): Promise<unknown> => {
    try {
      return await port.read("WIRELESS_GET", { existingLinkOnly: true });
    } catch {
      lockout.start();
      const probe = async () => {
        if (!(await reachable())) throw new Error("the control port is shut");
        return port.read("WIRELESS_GET");
      };
      return lockout.waitReady(probe, { fatal: fatalWait }).catch(() => undefined);
    }
  };

  // The job's own WIRELESS_GET snapshot.
  function wirelessSnapshot(job: WriteJobRow): unknown {
    const ids = JSON.parse(job.snapshotIdsJson ?? "[]") as number[];
    return ids.map((id) => snapshotsRepo.get(db, id)).find((s) => s?.name === "WIRELESS_GET")?.json;
  }

  // Why a write that is not about the main network's band switches fails on them, or null. ECO
  // Mode and the schedule are read after the radios settle. An apparent change (or a missing
  // switch) is read once more before it counts. On a change writes stop; only a guest or IoT
  // write is then put back, with what it set (never a `host` key), and the undo is read back.
  async function hostSwitchesMoved(job: WriteJobRow, current: unknown): Promise<string | null> {
    let undo: Record<string, unknown> | undefined;
    let before: unknown;
    let now: unknown = current;
    let limit = false;
    if (job.name === "WIRELESS_SET") {
      const stored = (JSON.parse(job.requestJson) as WriteBody).params;
      const kind = classifyWirelessParams(wifiSent.get(job.id) ?? stored).kind;
      const paths = JSON.parse(job.pathsJson) as string[];
      if (kind === "main" || paths.some((p) => /\.host\./.test(p))) return null;
      before = wirelessSnapshot(job);
      undo = wifiSent.get(job.id);
      limit = paths.some((p) => p.includes(".guest.bandwidth_limit."));
    } else if (job.name === "ECO_MODE_SETTINGS_SET" || job.name === "WIFI_SCHEDULE_SETTINGS_SET") {
      before = wirelessSnapshot(job);
      await settleRadios();
      now = await readWireless();
    } else if (job.name === "NETWORK_OPTIMIZATION_OPTIMIZE") {
      before = wirelessSnapshot(job);
    } else return null;
    // A limit write must also leave the guest's duration and local access as they were.
    const look = () => ({
      ...hostSwitches(before, now),
      guest: limit ? guestLimitSideChanges(before, now) : [],
    });
    let seen = look();
    if (seen.changed.length + seen.missing.length + seen.guest.length === 0) return null;
    await settleRadios();
    now = await readWireless();
    seen = look();
    if (seen.changed.length === 0 && seen.guest.length === 0) {
      if (seen.missing.length === 0) return null;
      const why = `${COULD_NOT_VERIFY}: the main network's on/off cannot be read on ${seen.missing.join(", ")}; nothing was re-sent`;
      stopWrites(job, why);
      return why;
    }
    const why = [
      seen.changed.length > 0 &&
        `the main network's on/off changed on ${seen.changed.join(", ")}: turn it back in the Deco app`,
      seen.guest.length > 0 &&
        `an unexpected change in ${seen.guest.join(", ")}: set it back in the Deco app`,
    ]
      .filter(Boolean)
      .join("; ");
    stopWrites(job, why);
    if (!undo) return `${why}; nothing was re-sent`;
    // The undo is a write too: the same state and shape checks as a forward one, on this read.
    const params = wirelessUndoParams(undo, before);
    const state = checkWirelessState(params, now);
    const weak = state.ok
      ? state.shapes.filter((x) => WIRELESS_SHAPE_GRADES[x] !== "m4-verified")
      : [];
    const refused = !state.ok
      ? state.why
      : weak.length > 0 && !deps.allowUnverified
        ? `shape ${weak.join(", ")} is below m4-verified`
        : null;
    if (refused) {
      return `${why}; what this write set was not put back (${refused}); nothing was re-sent`;
    }
    try {
      await send(job, { operation: "set", params }, true);
    } catch (err) {
      return `${why}; what this write set could not be put back (${errorText(err)})`;
    }
    await settleRadios();
    const after = await readWireless();
    const paths = leafPaths(params);
    if (after === undefined) return `${why}; what this write set was sent back but not read back`;
    return mismatches(pickPaths(after, paths), pickPaths(params, paths)).length === 0
      ? `${why}; what this write set was put back`
      : `${why}; what this write set was sent back but does not read as before`;
  }

  // The first read-back after a write (or restore): on the existing link at
  // once when there is one, else wait for the port with connect-only probes and
  // log in once it accepts. `verifyOnly` is a resume: no link, no restore.
  async function confirm(
    start: WriteJobRow,
    verifyOnly = false,
    spec?: WriteSpec,
  ): Promise<WriteJobRow> {
    let job = start;
    const paths = JSON.parse(job.pathsJson) as string[];
    // A job resumed long after its send: the user has had time to choose what is there, so
    // nothing is sent back and no watch starts. (`start`: the row before this run touched it.)
    const tooOld = () => verifyOnly && sentTooLongAgo(start, now());

    let current: unknown;
    let got = false;
    if (!verifyOnly && session.status().state === "connected") {
      try {
        current = await port.read(job.readName, { existingLinkOnly: true });
        got = true;
      } catch {
        // The link closed under us (the port shutting): wait for it below.
      }
    }
    if (!got) {
      const busyUntil = job.busyUntil ?? now() + limits.postWriteLockoutMs;
      job = update(job.id, { state: "router_busy", busyUntil });
      lockout.start(Math.max(0, busyUntil - now()));
      const probe = async () => {
        if (!(await reachable())) throw new Error("the control port is shut");
        return port.read(job.readName);
      };
      try {
        current = await lockout.waitReady(probe, { fatal: fatalWait });
      } catch (err) {
        // Sent and never verified: the Deco may hold a changed setting. A change with an undo
        // gets its snapshot back (unless no login can happen again); writes stop either way.
        const noLogin = fatalWait(err) || FATAL_STATES.includes(session.status().state);
        if (undoable(job) && !noLogin) {
          if (!tooOld()) return undoUnverified(job, errorText(err), {}, null);
          return fail(job, `${errorText(err)}; ${unconfirmedChange(job)}`, { stop: true });
        }
        return fail(job, err, { stop: true });
      }
    }
    job = update(job.id, { state: "verifying", busyUntil: null });

    const status = session.status();
    if (job.hostKey && status.pinnedFingerprint !== job.hostKey) {
      return fail(job, "the Deco's host key differs from the one the job was made against", {
        stop: true,
      });
    }

    const before = snapshotValues(job);
    let after = pickPaths(current, paths);
    const expected = job.restoreAttempted
      ? before
      : (JSON.parse(job.expectedJson) as Record<string, unknown>);
    const secrets = wifiSecrets.get(job.id);
    if (!job.restoreAttempted) Object.assign(expected, secrets);
    let bad = mismatches(after, expected);
    // A Wi-Fi write restarts the radios, and Device Isolation was slow to read back (7 s, job
    // 117): a first read-back that still shows the old value gets one more look after a settle
    // delay before it counts.
    const isolation = job.name === "CLIENT_ISOLATION_SET" || clientShape(job) === "isolation";
    if (
      bad.length > 0 &&
      !verifyOnly &&
      !job.restoreAttempted &&
      (isolation ||
        (job.disruptive && (job.area === "wifi" || job.area === "wan" || job.area === "eco"))) &&
      paths.every((p) => sameAt(p, after[p], before[p]))
    ) {
      await new Promise((resolve) =>
        setTimeout(
          resolve,
          isolation
            ? limits.isolationReadbackSettleMs
            : job.area === "wan"
              ? limits.wanReadbackSettleMs
              : limits.wifiReadbackSettleMs,
        ),
      );
      try {
        current = await port.read(job.readName, { existingLinkOnly: true });
        after = pickPaths(current, paths);
        bad = mismatches(after, expected);
      } catch {
        // keep the first read-back: it decides
      }
    }
    // The NAT, DDNS, Static Routing and LAN/DHCP writes apply after the Deco answers (job 63):
    // a read-back that has not settled is read again a few times before it counts. It has not
    // settled when it still shows the snapshot on every path, when a non-disruptive write is
    // part-way (some path already at the value it set), or when it is a restore (which must
    // reach the snapshot). A failed read ends the loop: the last read-back decides.
    let settleReadFailed: string | null = null;
    // A lan write (disruptive, watched) is only called "not applied" lanLateApplyWaitMs after it
    // was sent (the Deco's apply delay was seen at 6 s to 3 min).
    const forwardLan = job.area === "lan" && !job.restoreAttempted && job.rollbackOf === null;
    const waitUntil = (job.firstSentAt ?? now()) + limits.lanLateApplyWaitMs;
    if (LATE_APPLY_AREAS.has(job.area) && !verifyOnly) {
      const unsettled = () =>
        bad.length > 0 &&
        (job.restoreAttempted ||
          job.rollbackOf !== null ||
          paths.every((p) => sameAt(p, after[p], before[p])) ||
          (!job.disruptive && paths.some((p) => sameAt(p, after[p], expected[p]))));
      for (
        let tries = 0;
        (forwardLan ? now() < waitUntil : tries < limits.lanReadbackTries) && unsettled();
        tries++
      ) {
        await new Promise((resolve) => setTimeout(resolve, limits.lanReadbackSettleMs));
        try {
          current = await port.read(job.readName, { existingLinkOnly: true });
          after = pickPaths(current, paths);
          bad = mismatches(after, expected);
        } catch (err) {
          settleReadFailed = errorText(err);
          break;
        }
      }
    }
    // A client that drops off stops reporting keys. Missing is not a wrong value: read again,
    // then give up without sending anything back.
    if (job.name === "CLIENT_LIST_SET" && !job.restoreAttempted) {
      const params = (JSON.parse(job.requestJson) as WriteBody).params;
      const judge = () => {
        bad = mismatches(after, expected).filter((p) => !absentIsFine(params, current, p));
      };
      const missing = () => bad.length > 0 && bad.every((p) => after[p] === undefined);
      judge();
      for (let i = 0; i < limits.missingKeyReadbackTries && missing(); i++) {
        await new Promise((resolve) => setTimeout(resolve, limits.missingKeyReadbackSettleMs));
        try {
          current = await port.read(job.readName, { existingLinkOnly: true });
          after = pickPaths(current, paths);
          judge();
        } catch {
          break; // the last read-back decides
        }
      }
      if (missing()) {
        audit(job, "mismatch", before, after);
        return fail(
          job,
          `${COULD_NOT_VERIFY}: the Deco no longer reports the setting (the device may have disconnected); nothing was restored`,
          { stop: true, current: after },
        );
      }
    }
    const moved = await hostSwitchesMoved(job, current);
    if (moved) return fail(job, moved, { current: after });
    if (job.name === "WIRELESS_SET") {
      // The password is not on the row, so after a restart it cannot be checked.
      if (verifyOnly && paths.some((p) => p.endsWith(".password") && !(p in expected))) {
        return fail(job, "the password cannot be checked after a restart; nothing was re-sent", {
          stop: true,
          current: after,
        });
      }
    }
    // The rule itself is checked by the caller's `verify`, which a restart loses: the count alone
    // proves neither the rule nor that the others are unchanged.
    if (verifyOnly && job.area === "ipv6-firewall") {
      return fail(
        job,
        "the rule cannot be checked after a restart; compare the IPv6 firewall list with what you expect; nothing was re-sent",
        { stop: true, current: after },
      );
    }
    let customBad =
      bad.length === 0 && !verifyOnly && !job.restoreAttempted ? spec?.verify?.(current) : null;
    // WPS has no setting to compare by path: scanning, or a join that already happened.
    if (bad.length === 0 && !customBad && job.name === "WPS_SET") {
      customBad = wpsVerifyProblem((JSON.parse(job.requestJson) as WriteBody).params, current);
    }
    // A new LAN network must come with its DHCP pool and gateway: read them back too, else every
    // device would be left without a usable lease (verify failed: the change is reverted at once).
    if (
      bad.length === 0 &&
      !customBad &&
      job.name === "LAN_IP_SET" &&
      job.rollbackOf === null &&
      !verifyOnly &&
      !job.restoreAttempted
    ) {
      try {
        customBad = dhcpInNetworkProblem(current, await port.read("DHCP_GET"));
      } catch (err) {
        customBad = `the DHCP settings could not be read back (${errorText(err)})`;
      }
    }
    if (bad.length === 0 && !customBad) {
      const guard = pppoeGuards.get(job.id);
      pppoeGuards.delete(job.id);
      if (guard && !verifyOnly && !job.restoreAttempted) {
        const lost = await checkPppoe(guard, current);
        if (lost) {
          // A lost account: sending the old settings back cannot restore a secret the
          // Deco dropped. Stop and send nothing; the user re-enters it in the Deco app.
          // A line that is only down gets the snapshot back, then writes stop.
          if (lost.kind === "down" && undoable(job)) {
            return failThenUndo(job, lost.why, after, current);
          }
          const why = lost.kind === "lost" ? `${lost.why} ${RE_ENTER_PASSWORD}` : lost.why;
          return fail(job, why, { stop: true, current: after });
        }
      }
      // A watched write is `pending` in the same update that marks it done, so
      // no other write can slip in before the watch starts.
      const watched =
        !job.restoreAttempted && job.rollbackOf === null && getEntry(job.name)?.rollback === true;
      const expired = watched && tooOld();
      job = update(job.id, {
        state: job.restoreAttempted ? "restored" : "done",
        ...(watched && { rollbackState: "pending" as const }),
        ...(expired && { rollbackState: "expired" as const, rollbackReason: "stale" }),
      });
      if (expired) {
        audit(job, "rollback: expired while the panel was down, nothing sent", before, after);
        stopExpired(job);
      }
      const short =
        job.restoreAttempted && job.name === "CLIENT_LIST_SET" && job.snapshotId !== null
          ? priorityRestoreNote(
              parseRestore(job.restoreJson).body?.params,
              snapshotsRepo.get(db, job.snapshotId)?.json,
            )
          : null;
      if (short) job = update(job.id, { error: `${short} (${job.error ?? ""})` });
      // A restore sent by another write (unblock for a block) names it.
      const via = job.restoreAttempted ? parseRestore(job.restoreJson).write : undefined;
      if (via) job = update(job.id, { error: `${job.error ?? ""} (restored via ${via})`.trim() });
      audit(job, via ? `restored via ${via}` : job.state, before, after);
      return job;
    }

    audit(job, "mismatch", before, after);
    // The text is logged and stored: a list selector's MAC value is masked.
    const fields = bad.map((p) => p.replace(/\[([^=\]]+)=[^\]]*\]/g, "[$1]")).join(", ");
    const why = customBad ?? `read-back of ${fields} did not match`;
    if (verifyOnly) {
      const found = `${why} (found after a restart; nothing was re-sent)`;
      // Long after the send, the user has had time to choose what is there: stop and ask instead.
      if (undoable(job) && !tooOld()) return undoUnverified(job, found, after, current);
      return fail(job, found, { stop: true, current: after });
    }
    if (job.restoreAttempted) {
      return fail(job, `the restore did not verify: ${why}`, { stop: true, current: after });
    }
    // Still the snapshot value on every path: the write did not take, so there
    // is nothing to put back and no reason to send another write.
    if (paths.every((p) => sameAt(p, after[p], before[p]))) {
      // A late-applying write that may still land (DHCP server, LAN IP): never leave it
      // bare. Send the snapshot back so a later landing cannot strand the network, then stop.
      if (LATE_APPLY_AREAS.has(job.area) && undoable(job)) {
        const moved = lanIpMoved(job);
        const why2 = settleReadFailed
          ? job.name === "LAN_IP_SET"
            ? `the setting could not be read; the Deco may have moved to ${moved ?? "its new address"} (${settleReadFailed})`
            : `not applied: ${why} (a read-back failed while waiting: ${settleReadFailed})`
          : `not applied: ${why}`;
        lateWatch.set(job.id, { paths, expected, undone: true });
        return failThenUndo(job, why2, after, current);
      }
      // ceiling: every "not applied" stops writes. One sample only (LED): the
      // read-after-ACK delay measured 1.1 s on the M4. Relax to disruptive-only
      // after one more write type shows the same.
      const stopped = fail(job, `not applied: ${why}`, { stop: true, current: after });
      // A NAT, DDNS or routes write with no undo may still land (UPnP job 63 took up to 3 min):
      // watch until lanLateApplyWaitMs after the send and name it in the stop if it does.
      if (LATE_APPLY_AREAS.has(job.area) && job.rollbackOf === null && !job.restoreAttempted) {
        lateWatch.set(job.id, { paths, expected, undone: false });
        tailWork++;
        tail = tail
          .then(() => watchLateLanding(job))
          .catch((err) => log.error(`the late-landing watch failed: ${errorText(err)}`))
          .finally(() => {
            tailWork--;
          });
      }
      return stopped;
    }
    if (job.disruptive) {
      // A watched write that moved away from the snapshot but not to what it set:
      // the snapshot goes back at once, then writes stop.
      if (undoable(job)) return failThenUndo(job, why, after, current);
      return fail(job, `${why}; writes stopped`, { stop: true, current: after });
    }
    const snap = job.snapshotId === null ? undefined : snapshotsRepo.get(db, job.snapshotId);
    if (
      !job.restoreJson ||
      !snap ||
      job.mode !== deps.mode ||
      job.hostKey !== status.pinnedFingerprint ||
      snap.firmware !== status.firmware
    ) {
      return fail(
        job,
        `${why}; the restore is refused (snapshot is from another Deco or firmware)`,
        {
          stop: true,
          current: after,
        },
      );
    }
    if (
      job.name === "CLIENT_LIST_SET" &&
      undoDropsPriority(parseRestore(job.restoreJson).body?.params, current)
    ) {
      return fail(job, `${why}; ${PRIORITY_ON_MEANWHILE}`, { stop: true, current: after });
    }
    job = update(job.id, { restoreAttempted: true, state: "sending", error: why, busyUntil: null });
    try {
      const { body, lead = [], write } = parseRestore(job.restoreJson);
      for (const r of [...lead, body!]) await send(job, r, true, write);
    } catch (err) {
      return fail(job, `${why}; the restore was refused: ${errorText(err)}`, {
        stop: true,
        current: after,
      });
    }
    return confirm(job);
  }

  // The LAN, NAT, DDNS and routes jobs whose first change is still watched after an undo (or, with
  // no undo to send, after the stop) for "not applied" (never a second undo). When the first request went out is on the job row (firstSentAt).
  const lateWatch = new Map<
    number,
    { paths: string[]; expected: Record<string, unknown>; undone: boolean }
  >();

  // After the undo of a lan write that never showed: read the setting on the existing link
  // (no faster than lanLateWatchGapMs) until lanLateApplyWaitMs after the first send. If the
  // first change's values show up, writes stop naming them. Best effort: a failed read ends it
  // (logged); for a LAN IP change only it also rewrites the stop, since the Deco may have moved.
  async function watchLateLanding(job: WriteJobRow): Promise<void> {
    const w = lateWatch.get(job.id);
    lateWatch.delete(job.id);
    if (!w) return;
    const wait = WAN_AREAS.has(job.area) ? limits.wanLateApplyWaitMs : limits.lanLateApplyWaitMs;
    const until = (writeJobsRepo.get(db, job.id)?.firstSentAt ?? now()) + wait;
    while (now() < until) {
      await new Promise((resolve) =>
        setTimeout(resolve, Math.min(limits.lanLateWatchGapMs, Math.max(0, until - now()))),
      );
      try {
        const seen = pickPaths(await port.read(job.readName, { existingLinkOnly: true }), w.paths);
        if (mismatches(seen, w.expected).length === 0) {
          const row = writeJobsRepo.get(db, job.id) ?? job;
          stopWrites(
            row,
            `the first change of job ${job.id} landed after ${w.undone ? "its undo was sent" : "the gate called it not applied"}: the Deco now reads ${JSON.stringify(seen)}; check the setting in the Deco app. ${policyRepo.stopped(db)?.reason ?? ""}`.trim(),
          );
          return;
        }
      } catch (err) {
        log.warn(`late-landing watch of job ${job.id} ended: ${errorText(err)}`);
        if (job.name === "LAN_IP_SET") {
          const row = writeJobsRepo.get(db, job.id) ?? job;
          stopWrites(
            row,
            `the setting could not be read after the undo of job ${job.id} (${errorText(err)}); the Deco may now be at ${lanIpMoved(job) ?? "its new address"}: check the Deco app. ${policyRepo.stopped(db)?.reason ?? ""}`.trim(),
          );
        }
        return;
      }
    }
  }

  // Ends a job as failed with an undo to send (no stop yet: the stop would refuse the
  // revert); run() then sends its snapshot back (revertPartway).
  type UndoReason = "partial" | "verify_failed" | "unverified";
  const undoAfterFail = new Map<number, UndoReason>();
  function partway(job: WriteJobRow, why: string): WriteJobRow {
    undoAfterFail.set(job.id, "partial");
    return fail(
      job,
      `${why}; the change is only part-way, so the settings from before are being sent back`,
    );
  }

  // A watched forward write with an undo (registry rollback, not itself a rollback).
  const undoable = (job: WriteJobRow) =>
    getEntry(job.name)?.rollback === true &&
    job.rollbackOf === null &&
    job.restoreJson !== null &&
    !job.restoreAttempted;
  function failThenUndo(
    job: WriteJobRow,
    why: string,
    current: Record<string, unknown>,
    // the whole read-back (current holds only the written paths); null when there is none
    read: unknown,
    reason: UndoReason = "verify_failed",
  ): WriteJobRow {
    // The read-back reports IPv6 off and the undo would send it on: no undo, stop.
    if (job.name === "IPV6_SET" && job.restoreJson) {
      const { body, lead, write } = parseRestore(job.restoreJson);
      if (
        ipv6RestoreSetsOn(write ?? job.name, body, lead) &&
        (read as { enable_ipv6?: unknown } | null)?.enable_ipv6 === false
      ) {
        return fail(job, `${why}; ${IPV6_NO_AUTO_ON}`, { stop: true, current });
      }
    }
    undoAfterFail.set(job.id, reason);
    return fail(job, `${why}; the settings from before are being sent back, then writes stop`, {
      current,
    });
  }
  // The same, for a change nobody could confirm. A late-applying one is watched after the undo.
  function undoUnverified(
    job: WriteJobRow,
    why: string,
    current: Record<string, unknown>,
    read: unknown,
  ): WriteJobRow {
    if (LATE_APPLY_AREAS.has(job.area)) {
      lateWatch.set(job.id, {
        paths: JSON.parse(job.pathsJson) as string[],
        expected: JSON.parse(job.expectedJson) as Record<string, unknown>,
        undone: true,
      });
    }
    return failThenUndo(job, why, current, read, "unverified");
  }

  // Why a spec's preconditions fail on these reads, or null.
  function unmet(spec: WriteSpec, read: (name: string) => unknown): string | null {
    const why = spec.precondition?.check(read(spec.precondition.read));
    if (why) return `${why}; nothing sent`;
    if (spec.expectedPaths) {
      const fresh = read(spec.expectedPaths.read);
      const { values: must, ifReported = {} } = spec.expectedPaths;
      const off = [
        ...Object.entries(must).filter(([path, want]) => !sameAt(path, getPath(fresh, path), want)),
        ...Object.entries(ifReported).filter(([path, want]) => {
          const got = getPath(fresh, path);
          return got !== undefined && !sameAt(path, got, want);
        }),
      ].map(([path]) => path);
      if (off.length > 0) {
        return `${spec.expectedPaths.read} no longer holds ${off.join(", ")}; nothing sent`;
      }
    }
    return null;
  }

  async function execute(id: number, spec?: WriteSpec, verifyOnly = false): Promise<WriteJobRow> {
    let job = writeJobsRepo.get(db, id)!;
    if (!NEVER_SENT.includes(job.state)) {
      // A reboot has nothing to read back: a restart in between leaves its outcome unknown.
      const effect = getEntry(job.name)?.effect;
      if (effect) {
        const what = { reboot: "reboot", remove: "removal", optimize: "optimization" }[effect];
        return fail(job, `a restart interrupted the ${what} job; nothing was re-sent`, {
          stop: true,
        });
      }
      // A restart between the requests of one job: never assume nothing was sent.
      if (requestsOf(job).length > 1 && job.requestsSent < requestsOf(job).length) {
        const why = "a restart interrupted it between its requests";
        if (sentTooLongAgo(job, now())) {
          return fail(job, `${why}; ${unconfirmedChange(job)}`, { stop: true });
        }
        afterRestart.add(job.id);
        return partway(job, why);
      }
      return confirm(job, verifyOnly);
    }
    if (!spec) return fail(job, "interrupted by a restart before the write was sent");
    // A stop set while this job was queued must reach it: nothing is sent.
    // So must an undo still owed (only undo jobs go first), and an interrupt (drain).
    const stoppedNow = () => {
      const s = policyRepo.stopped(db);
      if (s) return `writes are stopped (job ${s.jobId}): ${s.reason}`;
      if (job.rollbackOf !== null) return undefined;
      if (draining) return "the run was interrupted: no new writes; nothing sent";
      if (undoAfterFail.size > 0 || undosOwed > 0) {
        return "an earlier change is being undone; nothing sent";
      }
      // Queued behind a watched write: nothing is sent while its Keep or Revert is open.
      const watch = rollback.pending()[0];
      return watch && `job ${watch.id} is waiting for Keep Changes or Revert; nothing sent`;
    };
    const stoppedBefore = stoppedNow();
    if (stoppedBefore) return fail(job, stoppedBefore);

    job = update(id, { state: "snapshotting" });
    // Every read the write affects, fresh, saved before anything is sent.
    const entry = getEntry(job.name)!;
    const reads = [
      ...new Set([
        job.readName,
        ...(entry.snapshotReads ?? []),
        ...(spec.expectedBefore ? [spec.expectedBefore.read] : []),
        ...(spec.expectedPaths ? [spec.expectedPaths.read] : []),
        ...(spec.precondition ? [spec.precondition.read] : []),
        ...(clientPin(job) ? ["DEVICE_LIST_GET", "WIRELESS_GET"] : []),
        ...(clientShape(job)?.startsWith("priority") ? ["BANDWIDTH_GET"] : []),
        ...(clientShape(job) === "isolation" ? ["CLIENT_ISOLATION_GET"] : []),
        ...(turnsScheduleOn(job) ? ["CLIENT_LIST_GET", "DEVICE_LIST_GET"] : []),
        ...(job.name === "WPS_SET" ? ["WIRELESS_GET"] : []),
      ]),
    ];
    const ids: number[] = [];
    const values = new Map<string, unknown>();
    let snapshotId: number | null = null;
    // An undo is never given up for a shut port or a dead link: it has one lockout window,
    // for all its snapshot reads together, to reach the Deco.
    const undoBy = job.rollbackOf === null ? null : now() + limits.postWriteLockoutMs;
    for (const name of reads) {
      const value = undoBy === null ? await port.read(name) : await readWhenOpen(name, undoBy);
      const status = session.status();
      const sid = snapshotsRepo.insert(db, {
        opcode: getEntry(name)!.opcode,
        name,
        json: value,
        readAt: now(),
        firmware: status.firmware,
      });
      ids.push(sid);
      values.set(name, value);
      if (name === job.readName) snapshotId = sid;
    }
    // So send() starts its own lock, with a fresh never-closed cutoff.
    if (undoBy !== null) lockout.clear();
    const status = session.status();
    job = update(id, {
      snapshotId,
      snapshotIdsJson: JSON.stringify(ids),
      hostKey: status.pinnedFingerprint,
    });
    if (status.readOnly) return fail(job, `the session is read-only: ${status.readOnlyReason}`);
    if (spec.rollbackOf !== undefined) {
      // An undo goes only to the Deco its snapshot came from. Checked here, after
      // the fresh reads above (the first login after a restart sets these).
      const orig = writeJobsRepo.get(db, spec.rollbackOf);
      const origSnap =
        orig?.snapshotId == null ? undefined : snapshotsRepo.get(db, orig.snapshotId);
      if (
        !orig ||
        !origSnap ||
        orig.hostKey !== status.pinnedFingerprint ||
        origSnap.firmware !== status.firmware
      ) {
        return fail(
          job,
          "the undo is refused: the Deco's host key or firmware differs; nothing sent",
        );
      }
    }
    if (
      spec.expectedBefore &&
      !sameValue(values.get(spec.expectedBefore.read), spec.expectedBefore.value)
    ) {
      return fail(
        job,
        `${spec.expectedBefore.read} changed since the body was built; nothing sent`,
      );
    }
    if (spec.nothingToSend?.(values.get(job.readName))) {
      // A WAN or IPv6 change may still land: the check after the undo keeps watching for it.
      const orig = WAN_AREAS.has(job.area) && writeJobsRepo.get(db, spec.rollbackOf!);
      if (orig) {
        lateWatch.set(orig.id, {
          paths: JSON.parse(orig.pathsJson) as string[],
          expected: JSON.parse(orig.expectedJson) as Record<string, unknown>,
          undone: false,
        });
      }
      job = update(id, { state: "done" });
      audit(job, "done: the Deco already holds the settings from before; nothing sent", {}, {});
      return job;
    }
    const blocked = unmet(spec, (name) => values.get(name));
    if (blocked) return fail(job, blocked);
    const snapshot = values.get(job.readName);
    const paths = JSON.parse(job.pathsJson) as string[];
    if (job.name === "BANDWIDTH_SET") {
      const { params } = JSON.parse(job.requestJson) as WriteBody;
      // The shape check covers undos too: no Revert may send an untested switch.
      const why =
        bandwidthStateProblem(params, snapshot, job.rollbackOf !== null) ??
        (deps.allowUnverified ? null : bandwidthShapeProblem(params, snapshot));
      if (why) return fail(job, `BANDWIDTH_SET refused: ${why}; nothing sent`);
    }
    if (job.name === "CLIENT_LIST_SET") {
      // Against the Deco's own fresh reads: only the one setting differs, and its shape's grade.
      const state = checkClientState((JSON.parse(job.requestJson) as WriteBody).params, {
        clients: snapshot,
        devices: values.get("DEVICE_LIST_GET"),
        wireless: values.get("WIRELESS_GET"),
        bandwidth: values.get("BANDWIDTH_GET"),
        isolation: values.get("CLIENT_ISOLATION_GET"),
      });
      if (!state.ok) return fail(job, `CLIENT_LIST_SET refused: ${state.why}; nothing sent`);
      if (CLIENT_SHAPE_GRADES[state.shape] !== "m4-verified" && !deps.allowUnverified) {
        return fail(job, `CLIENT_LIST_SET shape ${state.shape} is below m4-verified`);
      }
    }
    if (job.name === "CLIENT_ISOLATION_SET" && !deps.allowUnverified) {
      const on = (JSON.parse(job.requestJson) as WriteBody).params.enable === true;
      const why = on && isolationListProblem(values.get("CLIENT_LIST_GET"));
      if (why) return fail(job, `CLIENT_ISOLATION_SET refused: ${why}; nothing sent`);
    }
    if (entry.effect === "remove") {
      // Against the Deco's own fresh reads: there is no undo, so every entry is rechecked.
      const why = removeStateProblem(
        removeTargets((JSON.parse(job.requestJson) as WriteBody).params),
        {
          clients: values.get("CLIENT_LIST_GET"),
          blocked: values.get("BLOCKED_LIST_GET"),
          reserved: values.get("IP_RESERVATION_LIST_GET"),
        },
      );
      if (why) return fail(job, `CLIENT_LIST_REMOVE refused: ${why}; nothing sent`);
    }
    if (job.name === "WIRELESS_SET") {
      // Against the Deco's own fresh read: both bands off, bands that differ, a
      // password on an open network, a text change while a band is off, and
      // the grade of every shape the body really changes.
      // The row has no passwords: the check reads the body that will be sent.
      const params = (sendBodies.get(id) ?? requestsOf(job)).at(-1)!.params as Record<
        string,
        unknown
      >;
      // Without it hostSwitchesMoved sends nothing back.
      if (!spec.noPutBack) wifiSent.set(id, params);
      const state = checkWirelessState(params, snapshot);
      if (!state.ok)
        return fail(job, `WIRELESS_SET refused against the Deco's state: ${state.why}`);
      const weak = state.shapes.filter((x) => WIRELESS_SHAPE_GRADES[x] !== "m4-verified");
      if (weak.length > 0 && !deps.allowUnverified) {
        return fail(job, `WIRELESS_SET shape ${weak.join(", ")} is below m4-verified`);
      }
    }
    if (job.name === "ECO_MODE_SETTINGS_SET") {
      const shape = ecoShape((JSON.parse(job.requestJson) as WriteBody).params, snapshot);
      if (!shape) return fail(job, "ECO_MODE_SETTINGS_SET refused against the Deco's state");
      if (ECO_SHAPE_GRADES[shape] !== "m4-verified" && !deps.allowUnverified) {
        return fail(job, `ECO_MODE_SETTINGS_SET shape ${shape} is below m4-verified`);
      }
    }
    if (job.name === "WIFI_SCHEDULE_SETTINGS_SET") {
      const params = (JSON.parse(job.requestJson) as WriteBody).params;
      const shape = wifiScheduleShape(params, snapshot);
      if (!shape) return fail(job, "WIFI_SCHEDULE_SETTINGS_SET refused against the Deco's state");
      if (WIFI_SCHEDULE_SHAPE_GRADES[shape] !== "m4-verified" && !deps.allowUnverified) {
        return fail(job, `WIFI_SCHEDULE_SETTINGS_SET shape ${shape} is below m4-verified`);
      }
      // Turning it on switches radios off: whatever the caller allows.
      if (shape === "on") {
        let why = wiredToMainProblem(
          deps.hostMacs?.(),
          values.get("CLIENT_LIST_GET"),
          values.get("DEVICE_LIST_GET"),
        );
        if (!why) {
          const clock = await port.read("SYSTEM_TIME_GET").catch(() => undefined);
          why = scheduleWindowProblem(params, clock, limits.wifiScheduleMarginMin);
        }
        if (why) return fail(job, `Wi-Fi Schedule refused: ${why}; nothing sent`);
      }
    }
    if (job.name === "WPS_SET") {
      const params = (JSON.parse(job.requestJson) as WriteBody).params;
      const why = checkWpsState(params, snapshot, values.get("WIRELESS_GET"));
      if (why) return fail(job, `WPS refused: ${why}; nothing sent`);
      if (WPS_SHAPE_GRADES[wpsShape(params)] !== "m4-verified" && !deps.allowUnverified) {
        return fail(job, `WPS_SET shape ${wpsShape(params)} is below m4-verified`);
      }
    }
    if (job.name === "IPV4_SET") {
      // Against the Deco's own fresh reads: no change of connection type, a
      // static address outside its LAN subnet, and the grade of every shape.
      const state = checkIpv4State(
        (JSON.parse(job.requestJson) as WriteBody).params,
        snapshot,
        values.get("LAN_IP_GET"),
      );
      if (!state.ok) return fail(job, `IPV4_SET refused against the Deco's state: ${state.why}`);
      const weak = state.shapes.filter((x) => IPV4_SHAPE_GRADES[x] !== "m4-verified");
      if (weak.length > 0 && !deps.allowUnverified) {
        return fail(job, `IPV4_SET shape ${weak.join(", ")} is below m4-verified`);
      }
      ipv4Checked.set(job.id, (JSON.parse(job.requestJson) as WriteBody).params);
      // A re-dial must leave the PPPoE account as it was: remember a hash of it
      // (memory only) for the check after the write.
      const wan = (snapshot as { wan?: { dial_type?: string } } | undefined)?.wan;
      const body = (JSON.parse(job.requestJson) as WriteBody).params as { wan: object };
      // Every IPV4_SET on a PPPoE line (ping included): the account and every
      // setting the body did not name must come back unchanged.
      if (wan?.dial_type === "pppoe") {
        pppoeGuards.set(job.id, pppoeBefore(snapshot, values.get("INTERNET_GET"), body));
      }
    }
    if (job.name === "FIXED_WAN_PORT_SET") {
      // Against the Deco's own fresh read: only the port it says is linked is ever fixed.
      const state = checkWanPortState((JSON.parse(job.requestJson) as WriteBody).params, snapshot);
      if (!state.ok) {
        return fail(job, `FIXED_WAN_PORT_SET refused against the Deco's state: ${state.why}`);
      }
    }
    if ((job.name === "DHCP_SET" || job.name === "LAN_IP_SET") && spec.rollbackOf === undefined) {
      // Against the Deco's own fresh reads: the range or address must meet every rule, and keep
      // every reservation inside it. An undo is not held to this (the old state may not meet it).
      const state = checkLanState(
        job.name,
        (JSON.parse(job.requestJson) as WriteBody).params,
        {
          dhcp: values.get("DHCP_GET"),
          lan: values.get("LAN_IP_GET"),
          reservations: values.get("IP_RESERVATION_LIST_GET"),
          devices: values.get("DEVICE_LIST_GET"),
          ipv4: values.get("IPV4_GET"),
        },
        deps.hostNets?.() ?? null,
      );
      if (!state.ok) return fail(job, `${job.name} refused against the Deco's state: ${state.why}`);
      if (
        job.name === "DHCP_SET" &&
        !deps.allowUnverified &&
        dhcpShapesAgainst((JSON.parse(job.requestJson) as WriteBody).params, values.get("DHCP_GET"))
          .map((x) => LAN_SHAPE_GRADES[x])
          .some((g) => g !== "m4-verified")
      ) {
        return fail(job, `DHCP_SET refused: ${DHCP_POOL_REFUSAL}`);
      }
    }
    if (job.name === "LAN_IP_SET") {
      // Before anything is sent: the session must be able to follow the Deco to its new address,
      // and be aimed exactly at the address the fresh read reports (else it would look elsewhere).
      const at = (
        lanIpResultSchema.safeParse(snapshot).data as { lan_ip?: { ip?: string } } | undefined
      )?.lan_ip?.ip;
      if (!session.retarget || !session.currentHost || session.currentHost() !== at) {
        return fail(
          job,
          `LAN_IP_SET refused: the session cannot follow the Deco to a new address (aimed at ${session.currentHost?.() ?? "nothing"}, the Deco reports ${at ?? "nothing"})`,
        );
      }
    }
    if (job.name === "AUTO_LED_SET" && !deps.allowUnverified) {
      // Against the Deco's own fresh read: only the night-mode switch has run on the test M4.
      const other = ledUnverifiedKeys((JSON.parse(job.requestJson) as WriteBody).params, snapshot);
      if (other.length > 0) {
        return fail(job, `AUTO_LED_SET changing ${other.join(", ")} is below m4-verified`);
      }
    }
    if (job.name === "REBOOT_SCHEDULE_SET" && !deps.allowUnverified) {
      // Against the Deco's own fresh read: only an exact echo of it is a write-back.
      const shape = scheduleShape((JSON.parse(job.requestJson) as WriteBody).params, snapshot);
      if (!shape || SCHEDULE_SHAPE_GRADES[shape] !== "m4-verified") {
        return fail(job, `REBOOT_SCHEDULE_SET shape ${shape ?? "unknown"} is below m4-verified`);
      }
    }
    if (entry.effect === "reboot") {
      // Against the Deco's own fresh read: every target is listed and connected now.
      const nodes = deviceListResultSchema.parse(snapshot).device_list;
      // ceiling: the main Deco is never rebooted from here, because nothing would hold other
      // writes while it is away (the session drops and its host key may change). A persisted
      // hold on writes until the main Deco is seen back would lift this.
      const mains = nodes.filter((n) => n.role === "master").map((n) => n.device_id);
      if (mains.length === 0 || rebootTargets(job).some((id) => mains.includes(id))) {
        return fail(job, `${MAIN_REBOOT_REASON} Nothing sent.`);
      }
      const off = rebootTargets(job).filter(
        (id) => nodes.find((n) => n.device_id === id)?.group_status !== "connected",
      );
      if (off.length > 0) {
        return fail(job, "a Deco to reboot is not connected (or not listed); nothing sent");
      }
    }
    if (!spec.allowNewKeys && paths.some((p) => getPath(snapshot, p) === undefined)) {
      return fail(job, "the snapshot read lacks a changed field");
    }
    // A disruptive watched write with no restore (turning IPv6 off from a state the
    // builder cannot rebuild) is still watched: its revert fails and writes stop.
    const restoreJson =
      job.disruptive && (!entry.rollback || spec.rollbackOf !== undefined || !spec.restore)
        ? null
        : (() => {
            const r = buildRestoreBody(spec.restore, snapshot);
            return JSON.stringify({
              body: r.body,
              ...(r.lead.length > 0 && { lead: r.lead }),
              ...(spec.restoreWrite && { write: spec.restoreWrite }),
            });
          })();
    if (job.name === "NICKNAME_SET" && restoreJson) {
      // Built from this snapshot, which may be newer than the read the caller checked.
      const why = nicknameProblem(parseRestore(restoreJson).body?.params);
      if (why) return fail(job, `the undo for this change would be refused (${why}); nothing sent`);
    }
    // A watched write is sent only when its undo would pass the gate too (grade, shape,
    // word): a revert the policy refuses would leave the change in place.
    // A revert that turns IPv6 on is never automatic; the user's Revert is checked then.
    const fwd = (JSON.parse(job.requestJson) as WriteBody).params;
    const turnsOn = job.name === "IPV6_SET" && ipv6RevertTurnsOn(fwd, snapshot);
    if (restoreJson && entry.rollback && spec.rollbackOf === undefined && !turnsOn) {
      const r = parseRestore(restoreJson);
      try {
        for (const b of [...(r.lead ?? []), r.body!]) {
          checkPolicy({
            area: job.area,
            write: r.write ?? job.name,
            read: job.readName,
            enabledAreas: deps.enabledAreas,
            allowUnverified: deps.allowUnverified ?? false,
            acceptUnverifiedShapes: job.acceptUnverified,
            confirm: getEntry(r.write ?? job.name)?.confirmWord,
            params: b.params,
            enabledGuarded: deps.enabledGuarded,
            stopped: undefined,
          });
        }
      } catch (err) {
        return fail(
          job,
          `the undo for this change would be refused (${errorText(err)}); nothing sent`,
        );
      }
    }
    // Which Decos answer a ping now: Optimize's watch wants them all to answer again.
    const pinged =
      entry.effect === "optimize"
        ? await replying(deps.ping, decoIps(values.get("DEVICE_LIST_GET")))
        : [];
    const stoppedLate = stoppedNow();
    if (stoppedLate) return fail(job, stoppedLate);
    job = update(id, { state: "sending", restoreJson, firstSentAt: now() });
    // Request 1 on the gate's link; any later one only on the same link, right after the
    // previous ACK (the app's order). Only the last may end ambiguously (read back).
    const requests = sendBodies.get(id) ?? requestsOf(job);
    sendBodies.delete(id);
    // An undo whose link dropped after its snapshot reads, with proof nothing was sent: wait for
    // the Deco again within the same budget, check it still expects this undo, and send then.
    const sendFirst = async (): Promise<boolean> => {
      for (;;) {
        try {
          // An undo only on the link its reads just used: a dead one is waited for below,
          // with a probe first, never logged in to from here.
          return await send(job, requests[0]!, job.rollbackOf !== null);
        } catch (err) {
          if (undoBy === null || !waitingClears(err) || now() >= undoBy) throw err;
          log.warn(`undo job ${id} not sent yet, waiting: ${errorText(err)}`);
          // Nothing left: a restart during the wait must find it unsent.
          job = update(id, { state: "snapshotting", firstSentAt: null });
          await new Promise((resolve) => setTimeout(resolve, limits.lockedPortProbeGapMs));
          const fresh = await readWhenOpen(job.readName, undoBy);
          lockout.clear();
          const seen = session.status();
          if (seen.readOnly || seen.pinnedFingerprint !== job.hostKey) throw err;
          if (seen.firmware !== status.firmware) throw err;
          const why = unmet(spec, () => fresh);
          if (why) throw new Error(why);
          job = update(id, { state: "sending", firstSentAt: now() });
        }
      }
    };
    for (let i = 0; i < requests.length; i++) {
      const last = i === requests.length - 1;
      let acked: boolean;
      try {
        acked = i === 0 ? await sendFirst() : await send(job, requests[i]!, true);
      } catch (err) {
        if (i === 0) return fail(job, err); // nothing reached the Deco, or it refused it
        return partway(job, `request ${i + 1} of ${requests.length} failed: ${errorText(err)}`);
      }
      if (acked) job = update(id, { requestsSent: i + 1 });
      else if (!last) {
        return partway(job, `request ${i + 1} of ${requests.length} got no clear answer`);
      }
    }
    if (entry.effect === "reboot") return awaitReboot(job, values);
    if (entry.effect === "remove") return confirmRemoval(job, values);
    if (entry.effect === "optimize") return awaitOptimize(job, values, pinged);
    return confirm(job, false, spec);
  }

  const turnsScheduleOn = (job: WriteJobRow): boolean =>
    job.name === "WIFI_SCHEDULE_SETTINGS_SET" &&
    (JSON.parse(job.requestJson) as { params: { enable?: unknown } }).params.enable === true;

  const clientShape = (job: WriteJobRow) => {
    if (job.name !== "CLIENT_LIST_SET") return null;
    const cls = classifyClient((JSON.parse(job.requestJson) as WriteBody).params);
    return cls.kind === "ok" ? cls.shapes[0]! : null;
  };
  const clientPin = (job: WriteJobRow): boolean =>
    clientShape(job) === "link" || clientShape(job) === "linkOther";

  // A removal cannot be put back, so there is no restore: the job is done only when the Deco's
  // list no longer holds any removed entry and the block, reservation and owner lists still read
  // as they did. Anything else (no answer included) fails it and stops writes. Never resent.
  async function confirmRemoval(
    start: WriteJobRow,
    before: ReadonlyMap<string, unknown>,
  ): Promise<WriteJobRow> {
    let job = update(start.id, { state: "verifying" });
    const macs = removeTargets((JSON.parse(job.requestJson) as WriteBody).params);
    let problem = "the client list could not be read back";
    for (let i = 0; i < limits.removeReadbackTries; i++) {
      await new Promise((resolve) => setTimeout(resolve, limits.removeReadbackSettleMs));
      try {
        const list = clientListResultSchema.parse(
          await readWhenOpen("CLIENT_LIST_GET"),
        ).client_list;
        const listed = list.filter((c) => macs.includes(c.mac));
        // One listed as online again has reconnected: not a failed removal, only noted.
        const left = listed.filter((c) => c.online !== true).length;
        const back = listed.length - left;
        problem = left > 0 ? `${left} of ${macs.length} entries are still listed` : "";
        if (problem) continue;
        for (const name of [
          "BLOCKED_LIST_GET",
          "IP_RESERVATION_LIST_GET",
          "OWNER_LIST_GET",
        ] as const) {
          if (!sameValue(await readWhenOpen(name), before.get(name))) {
            problem = `${name} changed with the removal`;
            break;
          }
        }
        if (problem) break;
        // Every one back in the list looks the same as a removal the Deco ignored.
        const unproven = back === macs.length;
        job = update(job.id, {
          state: "done",
          busyUntil: null,
          ...(unproven && { error: `${REMOVE_UNPROVEN}every removed device is listed again` }),
        });
        const note = back > 0 ? `done: ${back} reconnected and listed again` : "done";
        audit(job, note, { entries: macs.length }, { entries: back });
        return job;
      } catch (err) {
        if (fatalWait(err)) return fail(job, err, { stop: true });
        problem = `the client list could not be read back (${errorText(err)})`;
        // Already waited a whole window for the port: another try would only wait another.
        if (err instanceof LockoutTimeoutError) break;
      }
    }
    return fail(
      job,
      `${problem}. A removal cannot be undone: check the client list in the Deco app`,
      { stop: true },
    );
  }

  const rebootTargets = (job: WriteJobRow): string[] =>
    (
      (JSON.parse(job.requestJson) as WriteBody).params as { device_list: { device_id: string }[] }
    ).device_list.map((d) => d.device_id);

  // A read made after a write, while the control port may be closing. With a live link it uses
  // only that link (one that drops in between must not log in unprobed). Without one the port is
  // asked first (connect-only): a login cut off by a closing port after the password was sent
  // would set the persisted login lock.
  async function watchRead(name: string): Promise<unknown> {
    if (session.status().state === "connected") {
      return port.read(name, { existingLinkOnly: true });
    }
    if (!(await reachable())) throw new Error("the control port is shut");
    return port.read(name);
  }

  // A watched read that waits out a shut port (after any write it can stay shut for 60-95 s),
  // a dead link or reconnect_wait instead of failing: for the removal and PPPoE checks and an
  // undo's snapshot. A live link costs no delay. Throws only when waiting cannot help (a
  // rejected login, a changed host key) or `until` (default: one lockout window) has passed.
  async function readWhenOpen(name: string, until?: number): Promise<unknown> {
    // The failing read itself may have set the login lock or seen a new host key.
    const fatal = (err: unknown) => fatalWait(err) || FATAL_STATES.includes(session.status().state);
    try {
      return await watchRead(name);
    } catch (err) {
      if (fatal(err)) throw err;
      lockout.start(until === undefined ? undefined : Math.max(0, until - now()));
      return lockout.waitReady(() => watchRead(name), { fatal });
    }
  }

  // A reboot changes no setting: the ACK is not proof, and there is nothing to read back or put
  // back. Never resent. Only satellites get this far. They are watched on the node list, at the
  // fast loop's pace, until they are connected again no sooner than rebootSettleMs after the send
  // (a Deco can come back briefly and drop again); still being online is not a failure, but a
  // reboot never seen is reported as unproven. The node list can miss a reboot altogether, so the
  // panel host also pings them: misses (while the main Deco replies) count as away, and a Deco that
  // had replied must reply again.
  async function awaitReboot(
    start: WriteJobRow,
    before: ReadonlyMap<string, unknown>,
  ): Promise<WriteJobRow> {
    let job = start;
    const done = (note: string | null, seen?: string) => {
      const row = update(job.id, { state: "done", busyUntil: null, error: note });
      audit(row, note ? `done: ${note}` : `done${seen ? `: ${seen}` : ""}`, {}, {});
      return row;
    };
    // No ACK: it may or may not be restarting. Never sent again, and writes stop.
    if (job.requestsSent < 1) {
      return fail(
        job,
        "the reboot got no clear answer; the Deco may be restarting; it is not sent again",
        { stop: true },
      );
    }
    const ids = rebootTargets(job);
    job = update(job.id, { state: "router_busy", busyUntil: now() + limits.rebootWatchMaxMs });
    const nodeList = before.get("DEVICE_LIST_GET");
    const pings = watchPings(deps.ping, decoIps(nodeList, { ids }), now, {
      control: decoIps(nodeList, { role: "master" })[0],
    });
    try {
      return await watchReboot(job, ids, pings, done);
    } finally {
      pings.stop();
    }
  }

  async function watchReboot(
    job: WriteJobRow,
    ids: string[],
    pings: ReturnType<typeof watchPings>,
    done: (note: string | null, seen?: string) => WriteJobRow,
  ): Promise<WriteJobRow> {
    const from = now();
    let listAwayAt: number | null = null;
    let back = 0;
    while (now() - from < limits.rebootWatchMaxMs) {
      await new Promise((resolve) => setTimeout(resolve, limits.rebootWatchPollMs));
      let up: boolean;
      try {
        const nodes = deviceListResultSchema.parse(await watchRead("DEVICE_LIST_GET")).device_list;
        up = ids.every((id) => nodes.find((n) => n.device_id === id)?.group_status === "connected");
      } catch (err) {
        if (fatalWait(err)) return fail(job, err, { stop: true });
        back = 0;
        continue;
      }
      if (!up) {
        listAwayAt ??= now();
        back = 0;
        continue;
      }
      back += 1;
      if (back < limits.rebootStablePolls || now() - from < limits.rebootSettleMs) continue;
      if (pings.silent()) continue;
      const awayAt = pings.awayAt() ?? listAwayAt;
      if (awayAt === null) return done(`${REBOOT_UNPROVEN}the Deco was not seen to go offline`);
      // The list alone can be stale, so it cannot vouch for the return.
      if (!pings.replying()) {
        return done(`${REBOOT_UNPROVEN}the Deco does not answer a ping, so check it is back`);
      }
      const at = (ms: number) => new Date(ms).toISOString();
      const by = pings.awayAt() === null ? "node list" : "ping";
      return done(null, `seen away (${by}) from ${at(awayAt)}, back by ${at(now())}`);
    }
    return fail(job, "the reboot was sent but the Deco has not come back online; check it", {
      stop: true,
    });
  }

  // Optimize picks new channels: there is no undo, so it is never resent or restored. The Wi-Fi
  // may drop for a while. Done when the Wi-Fi read answers and every Deco that was online before
  // is connected again. The node list can miss a Deco that dropped out, so those that replied to a
  // ping before the send are pinged all through and must be replying, no sooner than
  // optimizationPingWindowMs; a Deco with no such evidence makes the done "unproven"; a new channel is the result, not a condition. A main-network band switch
  // that moved fails the job and stops writes. Unacknowledged, it is watched the same way, then
  // fails and stops writes whatever the watch saw.
  async function awaitOptimize(
    start: WriteJobRow,
    before: ReadonlyMap<string, unknown>,
    pinged: readonly string[],
  ): Promise<WriteJobRow> {
    let job = start;
    const unacked = job.requestsSent < 1;
    const give = (why: string) =>
      fail(job, unacked ? `Optimize got no clear answer and is not sent again; ${why}` : why, {
        stop: true,
      });
    const online = (value: unknown) =>
      deviceListResultSchema
        .parse(value)
        .device_list.filter((n) => n.group_status === "connected")
        .map((n) => n.device_id);
    const nodeList = before.get("DEVICE_LIST_GET");
    const wanted = online(nodeList);
    const unseen = wanted.filter(
      (id) => !decoIps(nodeList, { ids: [id ?? ""] }).some((ip) => pinged.includes(ip)),
    ).length;
    const unproven =
      unseen > 0 &&
      `${REBOOT_UNPROVEN}${unseen} Deco(s) could not be pinged, so a drop-out could have gone unseen`;
    // At least the scan's own estimate, capped so the stable polls still fit in the watch.
    const settleMs = Math.min(
      Math.max(
        limits.optimizationSettleMs,
        (optimizeSeconds.get(job.id) ?? 0) * 1000,
        pinged.length > 0 ? limits.optimizationPingWindowMs : 0,
      ),
      limits.optimizationWatchMaxMs -
        (limits.optimizationStablePolls + 1) * limits.optimizationWatchPollMs,
    );
    job = update(job.id, {
      state: "router_busy",
      busyUntil: now() + limits.optimizationWatchMaxMs,
    });
    const from = now();
    let back = 0;
    const pings = watchPings(deps.ping, pinged, now, { known: true });
    try {
      while (now() - from < limits.optimizationWatchMaxMs) {
        await new Promise((resolve) => setTimeout(resolve, limits.optimizationWatchPollMs));
        let wireless: unknown;
        try {
          const up = online(await watchRead("DEVICE_LIST_GET"));
          back = wanted.every((id) => up.includes(id)) ? back + 1 : 0;
          if (back < limits.optimizationStablePolls) continue;
          if (now() - from < settleMs || pings.silent()) continue;
          wireless = await watchRead("WIRELESS_GET");
        } catch (err) {
          if (fatalWait(err)) return give(errorText(err));
          back = 0;
          continue;
        }
        job = update(job.id, { state: "verifying", busyUntil: null });
        const moved = await hostSwitchesMoved(job, wireless);
        const old = before.get("WIRELESS_GET");
        const channels = { before: bandChannels(old), after: bandChannels(wireless) };
        const changed = otherWifiChanges(old, wireless);
        optimizationStore.setResult(db, { at: now(), jobId: job.id, ...channels, changed });
        const kept = keptChannels(channels.before, channels.after);
        const note = [
          unproven,
          kept && KEPT_CHANNELS,
          changed.length > 0 && `other Wi-Fi fields changed: ${changed.join(", ")}`,
        ]
          .filter(Boolean)
          .join("; ")
          .slice(0, limits.jobErrorMaxChars);
        if (moved) return unacked ? give(moved) : fail(job, moved);
        if (unacked) {
          const seen = channels.after.map((b) => `${b.band} ${b.channel ?? "unknown"}`).join(", ");
          return give(`every Deco came back, channels ${seen}${note ? `; ${note}` : ""}`);
        }
        job = update(job.id, { state: "done", error: note || null });
        audit(
          job,
          note ? `done: ${note}` : "done",
          { channels: channels.before },
          { channels: channels.after },
        );
        return job;
      }
      return give(
        unacked
          ? "the Wi-Fi settings or a Deco have not come back; check the Deco app"
          : "Optimize was sent but the Wi-Fi settings or a Deco have not come back; check the Deco app",
      );
    } finally {
      pings.stop();
    }
  }

  const run = async (id: number, spec?: WriteSpec, verifyOnly = false): Promise<WriteJobRow> => {
    let job: WriteJobRow;
    try {
      job = await execute(id, spec, verifyOnly);
    } catch (err) {
      log.error(`write job ${id} failed: ${errorText(err)}`);
      const row = writeJobsRepo.get(db, id)!;
      // Past the point of sending, the Deco may hold a half-applied write.
      job = fail(row, err, { stop: !NEVER_SENT.includes(row.state) });
    } finally {
      owned.delete(id);
      if (soleJob?.id === id) soleJob = null;
      optimizeSeconds.delete(id);
      // A refused or failed job never keeps a PPPoE password in memory.
      sendBodies.delete(id);
      ipv4Checked.delete(id);
      wifiSecrets.delete(id);
      wifiSent.delete(id);
    }
    if (job.name === "IPV6_SET" && !NEVER_SENT.includes(job.state)) ipv6JustSent = true;
    const undo = undoAfterFail.get(id);
    if (undo) {
      undoAfterFail.delete(id);
      job = await revertPartway(job, undo);
    }
    // The note is on the row too, so a job resumed after a restart keeps it.
    const note = spec?.failureNote ?? job.failureNote;
    if (note && job.state === "failed") {
      job = update(job.id, {
        error: `${note} (${job.error ?? "failed"})`.slice(0, limits.jobErrorMaxChars),
      });
    }
    if (spec?.stopOnFailure && job.state === "failed" && !policyRepo.stopped(db)) {
      stopWrites(job, withLogin(job, job.error ?? "a job that must not fail failed"));
    }
    // Its countdown starts once the post-write lockout has cleared (enqueue).
    if (job.state === "done" && job.rollbackState === "pending") toBegin.add(job.id);
    deps.onJobEnd?.([job.readName, ...(getEntry(job.name)?.snapshotReads ?? [])]);
    return job;
  };

  function submitSpec(spec: WriteSpec, internal: boolean): Submitted {
    // Gate-internal: only the gate's own revert names the job it undoes.
    if (!internal && (spec.rollbackOf !== undefined || spec.nothingToSend)) {
      throw new GateRefusedError("bad_spec", "rollbackOf is set by the gate only");
    }
    if (!internal && soleJob !== null) {
      throw new GateRefusedError("busy", `job ${soleJob.id} is ${soleJob.doing}; try again after`);
    }
    // Nothing queues behind a scan (the radios are busy with it).
    const scanWhy = internal ? null : scanGuard.blocks(db, now());
    if (scanWhy) throw new GateRefusedError("busy", scanWhy);
    if (!internal && draining) {
      throw new GateRefusedError("draining", "the run was interrupted: no new writes");
    }
    if (!internal) {
      const waiting = rollback.pending().find(Boolean);
      if (waiting) {
        throw new GateRefusedError(
          "busy",
          `job ${waiting.id} is waiting for Keep Changes or Revert`,
        );
      }
    }
    // A speed test saturates the line: a watched write's connectivity check could fail on it and
    // revert a good change. Only the gate's own undo jobs (internal) go out regardless.
    const entry = getEntry(spec.write);
    const onLine = entry?.rollback === true || entry?.effect === "optimize";
    if (!internal && deps.lineLoad?.active() && onLine) {
      throw new GateRefusedError("busy", "a speed test is running; try again when it has finished");
    }
    return submitNow(spec, internal && spec.rollbackOf !== undefined);
  }

  // Every request of the job passes the same checks (shape grades per body).
  // `undo`: the gate's own revert of a job it sent. Switching an area off stops new changes, never
  // the undo of one already on the Deco; every other check (stop, grade, shape, word) still holds.
  const policyFor = (spec: WriteSpec, undo = false) => {
    for (const lead of spec.leadRequests ?? []) {
      if (!isEnvelope(lead)) {
        throw new GateRefusedError("bad_spec", 'every request needs {"operation","params"}');
      }
      checkPolicy({ ...policyInput(spec, undo), params: lead.params });
    }
    return checkPolicy(policyInput(spec, undo));
  };
  const policyInput = (spec: WriteSpec, undo: boolean) => ({
    area: spec.area,
    write: spec.write,
    read: spec.read,
    enabledAreas: undo ? [...deps.enabledAreas, spec.area] : deps.enabledAreas,
    allowUnverified: deps.allowUnverified ?? false,
    acceptUnverifiedShapes: spec.acceptUnverified === true,
    confirm: spec.confirm,
    params: spec.body?.params as unknown,
    enabledGuarded: deps.enabledGuarded,
    stopped: policyRepo.stopped(db),
  });

  function submitNow(spec: WriteSpec, undo: boolean): Submitted {
    const entry = policyFor(spec, undo);
    const reboot = entry.effect === "reboot";
    // A removal has its own check after the send, and nothing that could put it back.
    const removal = entry.effect === "remove";
    if (removal && (spec.restore || spec.restoreWrite || spec.leadRequests || spec.paths.length)) {
      throw new GateRefusedError("bad_spec", "a removal takes no paths, restore or lead requests");
    }
    // A reboot is one request with nothing to verify or restore, and never queues behind
    // another change.
    if (reboot && (spec.restore || spec.leadRequests || spec.paths.length > 0)) {
      throw new GateRefusedError("bad_spec", "a reboot takes no paths, restore or lead requests");
    }
    if (reboot && (writeJobsRepo.anyActive(db) || tailWork > 0)) {
      throw new GateRefusedError("busy", "another change is still being applied; try again after");
    }
    // Optimize has no undo: one empty request, alone, and only on a recent scan that asked.
    const optimize = entry.effect === "optimize";
    if (
      optimize &&
      (spec.restore || spec.restoreWrite || spec.leadRequests || spec.paths.length > 0)
    ) {
      throw new GateRefusedError("bad_spec", "Optimize takes no paths, restore or lead requests");
    }
    if (optimize) {
      if (writeJobsRepo.anyActive(db) || tailWork > 0) {
        throw new GateRefusedError(
          "busy",
          "another change is still being applied; try again after",
        );
      }
      const why = scanProblem(db, now());
      if (why) throw new GateRefusedError("no_scan", why);
    }
    // The checks against the fresh read look at the main body only, so no other write may lead
    // with a second body.
    if (spec.leadRequests?.length && entry.name !== "IPV6_SET") {
      throw new GateRefusedError("bad_spec", "only IPV6_SET takes lead requests");
    }
    const params: unknown = spec.body?.params;
    if (
      typeof spec.body?.operation !== "string" ||
      typeof params !== "object" ||
      params === null ||
      (spec.paths.length === 0 && !reboot && !removal && !optimize)
    ) {
      throw new GateRefusedError("bad_spec", 'a write needs {"operation","params"} and paths');
    }
    if (spec.restoreWrite === "WIRELESS_SET") {
      throw new GateRefusedError(
        "bad_spec",
        "WIRELESS_SET is never restored by the gate: it is disruptive, undo it by hand",
      );
    }
    if (spec.restoreWrite) {
      // The restore is a write too: the same policy checks, with the job's
      // confirm, and nothing disruptive or word-guarded.
      const other = checkPolicy({
        area: spec.area,
        write: spec.restoreWrite,
        read: spec.read,
        enabledAreas: deps.enabledAreas,
        allowUnverified: deps.allowUnverified ?? false,
        confirm: spec.confirm,
        stopped: policyRepo.stopped(db),
      });
      if (other.disruptive || other.confirmWord) {
        throw new GateRefusedError(
          "bad_spec",
          "the restore write must not be disruptive or need a typed word",
        );
      }
    }
    const disruptive = Boolean(entry.disruptive || spec.disruptive);
    if (!disruptive && !spec.restore) {
      throw new GateRefusedError("bad_spec", "a non-disruptive write needs a restore");
    }
    // A PPPoE password is sent, never stored or compared: no path may name it.
    if (spec.paths.some((p) => /(^|\.)user_info\.password$/.test(p))) {
      throw new GateRefusedError("bad_spec", "a password is never a verified path");
    }
    const expected = spec.expected ?? pickPaths(params, spec.paths);
    if (spec.paths.some((p) => expected[p] === undefined)) {
      throw new GateRefusedError("bad_spec", "a changed field has no expected value");
    }
    // Wi-Fi passwords are never written to a job row: they stay in memory with the body.
    const wifi = entry.name === "WIRELESS_SET";
    const store = (v: unknown) =>
      wifi ? stripPasswords(stripSnapshotSecrets(v)) : stripSnapshotSecrets(v);
    const isSecret = (p: string) => wifi && p.endsWith(".password");
    const pick = (keep: boolean) =>
      Object.fromEntries(Object.entries(expected).filter(([p]) => isSecret(p) === keep));
    const at = now();
    const id = writeJobsRepo.createIfIdle(
      db,
      {
        area: spec.area,
        name: entry.name,
        opcode: entry.opcode,
        disruptive,
        mode: deps.mode,
        requestJson: JSON.stringify(store(spec.body)),
        leadJson: spec.leadRequests?.length ? JSON.stringify(store(spec.leadRequests)) : null,
        readName: spec.read,
        pathsJson: JSON.stringify(spec.paths),
        expectedJson: JSON.stringify(pick(false)),
        failureNote: spec.failureNote ?? null,
        rollbackOf: spec.rollbackOf ?? null,
        acceptUnverified: spec.acceptUnverified === true,
        createdAt: at,
        updatedAt: at,
      },
      owned,
    );
    if (id === undefined) {
      throw new GateRefusedError("busy", "another write job is in flight (another process?)");
    }
    // Before soleJob is set, so a throw here cannot leave it set.
    if (optimize) optimizeSeconds.set(id, useScan(db, at));
    owned.add(id);
    if (reboot) soleJob = { id, doing: "rebooting a Deco" };
    if (optimize) soleJob = { id, doing: "optimizing the Wi-Fi" };
    created.add(id);
    const requests = [...(spec.leadRequests ?? []), spec.body];
    if (!sameValue(store(requests), requests)) sendBodies.set(id, requests);
    if (wifi) wifiSecrets.set(id, pick(true));
    return { jobId: id, finished: enqueue(() => run(id, spec)) };
  }

  // Before Keep is accepted for a LAN IP / DHCP change (once the late-apply wait is over): the
  // setting still reads what was written, and the lists its guard used still pass it. Existing
  // link only. Throws GateRefusedError("lan_changed"); a failed read refuses too.
  async function lanKeepProblem(job: WriteJobRow): Promise<string | null> {
    const read = (name: string) => port.read(name, { existingLinkOnly: true });
    try {
      const current = await read(job.readName);
      const bad = mismatches(
        pickPaths(current, JSON.parse(job.pathsJson) as string[]),
        JSON.parse(job.expectedJson) as Record<string, unknown>,
      ).filter((p) => !isDerivedLanPath(job.name, p));
      if (bad.length > 0)
        return `${job.readName} no longer reads what was written (${bad.join(", ")})`;
      const old = new Map<string, unknown>();
      for (const sid of JSON.parse(job.snapshotIdsJson) as number[]) {
        const row = snapshotsRepo.get(db, sid);
        if (row) old.set(row.name, row.json);
      }
      const reservations = await read("IP_RESERVATION_LIST_GET");
      const params = (JSON.parse(job.requestJson) as WriteBody).params;
      // The guard's own rules against the fresh lists; the pool/address from before the write is
      // "current" (the snapshot), as it was when the write was checked.
      const state =
        job.name === "DHCP_SET"
          ? checkLanState(
              "DHCP_SET",
              params,
              {
                dhcp: old.get("DHCP_GET"),
                lan: await read("LAN_IP_GET"),
                reservations,
                devices: await read("DEVICE_LIST_GET"),
              },
              deps.hostNets?.() ?? null,
            )
          : checkLanState(
              "LAN_IP_SET",
              params,
              { lan: old.get("LAN_IP_GET"), reservations, ipv4: old.get("IPV4_GET") },
              deps.hostNets?.() ?? null,
            );
      return state.ok ? null : `the lists it was checked against changed: ${state.why}`;
    } catch (err) {
      return `the setting could not be re-read (${errorText(err)})`;
    }
  }

  // One re-read per job at a time, never more often than lanLateWatchGapMs: a call inside the
  // gap shares the one in flight, or gets its result.
  const keepReads = new Map<number, { at: number; result: Promise<string | null> }>();

  async function keepChanges(id: number): Promise<WriteJobRow | undefined> {
    const job = writeJobsRepo.get(db, id);
    if (job?.rollbackState === "pending" && LAN_LATE_WRITES.has(job.name)) {
      rollback.keepAllowed(id); // the wait and the connectivity check, before any read
      let entry = keepReads.get(id);
      if (!entry || now() - entry.at >= limits.lanLateWatchGapMs) {
        entry = { at: now(), result: lanKeepProblem(job) };
        keepReads.set(id, entry);
      }
      const why = await entry.result;
      if (why) throw new GateRefusedError("lan_changed", `${why}; Revert, or wait and try again`);
    }
    const kept = rollback.keep(id);
    if (kept) keepReads.delete(id);
    return kept;
  }

  return {
    submit: (spec) => submitSpec(spec, false),
    check: (spec) => void policyFor(spec),
    keepChanges,
    drain: () => void (draining = true),
    createdIds: () => created,
    revertTurnsIpv6On,
    revertTurnsQosOn(job) {
      if (job.name !== "BANDWIDTH_SET" || job.snapshotId === null) return false;
      const params = (JSON.parse(job.requestJson) as WriteBody).params;
      return bandwidthRevertTurnsOn(params, snapshotsRepo.get(db, job.snapshotId)?.json);
    },
    heldSecretBodies: () => sendBodies.size,
    dispose: () => rollback.dispose(),
    async revertChanges(id, opts = {}) {
      const job = writeJobsRepo.get(db, id);
      // Turning IPv6 back on needs the user's word, given after the outage warning.
      if (job && revertTurnsIpv6On(job) && opts.confirm !== getEntry("IPV6_SET")?.confirmWord) {
        throw new GateRefusedError(
          "unconfirmed",
          "Reverting turns IPv6 back on, which can cut the internet on some lines: type the confirmation word to revert",
        );
      }
      // Only a Revert with the word may send enable_ipv6: true without IPv6 being on
      // already. Every other revert (scripts, settleRun, an interrupt, a Revert that
      // needed no word) is held to the IPv6-on precondition in sendRollback.
      if (
        (opts.pressed && job?.name === "BANDWIDTH_SET") ||
        (opts.confirm !== undefined && opts.confirm === getEntry("IPV6_SET")?.confirmWord)
      ) {
        confirmedOn.add(id);
      }
      try {
        return await rollback.revert(id, "user");
      } finally {
        confirmedOn.delete(id);
      }
    },
    preflight(area) {
      const stopped = policyRepo.stopped(db);
      if (stopped) {
        throw new GateRefusedError(
          "writes_stopped",
          `writes are stopped after job ${stopped.jobId}: ${stopped.reason}`,
        );
      }
      if (!deps.enabledAreas.includes(area)) {
        throw new GateRefusedError("area_off", `writes are not enabled for "${area}"`);
      }
    },

    async resume() {
      const jobs = writeJobsRepo
        .listByStates(db, [...NEVER_SENT, ...RESUME_STATES])
        // Only this Deco's jobs; a job from the other mode is left alone.
        .filter((j) => j.mode === deps.mode);
      for (const j of jobs) owned.add(j.id);
      // Reverts proven unsent: their original (rollbackOf) -> when the undo job was made.
      const unsent = jobs.filter((j) => j.rollbackOf !== null && NEVER_SENT.includes(j.state));
      const lost = new Map<number, number | undefined>(
        writeJobsRepo
          .listByStates(db, ["done", "failed"])
          .filter((j) => j.mode === deps.mode && j.rollbackState === "reverted")
          .filter((j) => j.rollbackJobId === null)
          .map((j) => [j.id, undefined]),
      );
      for (const u of unsent) lost.set(u.rollbackOf!, u.createdAt);
      // Undos that finished just before the restart, whose line check and owed stop were lost.
      const unchecked = writeJobsRepo
        .listByStates(db, ["done", "failed"])
        .filter((j) => j.mode === deps.mode && j.rollbackState === "reverted")
        .flatMap((j) => {
          const u = j.rollbackJobId === null ? undefined : writeJobsRepo.get(db, j.rollbackJobId);
          const recent = u && now() - u.updatedAt <= limits.rollbackBootGraceMs;
          return recent && (u.state === "done" || u.state === "failed") ? [u] : [];
        })
        .filter((u) => !auditRepo.has(db, u.rollbackOf!, REVERT_CHECKED));
      // Queued before the unsent rows are ended, so a restart in between still finds them.
      for (const [id, madeAt] of lost) await requeueRevert(id, madeAt);
      for (const u of unsent) fail(u, "interrupted by a restart before the write was sent");
      const rest = jobs.filter((j) => !unsent.includes(j));
      await Promise.all(rest.map((j) => enqueue(() => run(j.id, undefined, true))));
      // An undo that may have been sent is only read back. For it and for one that had
      // finished, the stop it owed is set again and the line is checked.
      for (const u of [...unchecked, ...rest.filter((j) => j.rollbackOf !== null)]) {
        const forward = writeJobsRepo.get(db, u.rollbackOf!);
        if (!forward) continue;
        const undo = writeJobsRepo.get(db, u.id)!;
        const login = sentPppoeLogin(forward);
        const stopAfter =
          stopAfterUndo(forward, forward.rollbackReason) ??
          (login ? PPPOE_LOGIN_REVERTED : undefined);
        const why = owedStop(undo, stopAfter);
        if (why && !policyRepo.stopped(db)) stopWrites(undo, withLogin(undo, why));
        checkAfterUndo(forward, Promise.resolve(undo), stopAfter, login);
      }
      await rollback.resume();
    },

    // Waits until the queue is idle, including work a job appended while it ran
    // (an undo and its post-revert check).
    settled: async () => {
      for (;;) {
        const t = tail;
        await t;
        if (t === tail) return;
      }
    },
    holdsReads: () => soleJob !== null,
    undoing: () => undosOwed > 0 || tailWork > 0,
    busy: () =>
      writeJobsRepo.anyActive(db) || tailWork > 0
        ? "a change is being applied, checked or is waiting for Keep Changes or Revert"
        : scanGuard.blocks(db, now()),
    writesStopped: () => policyRepo.stopped(db),
    clearWritesStopped: () => policyRepo.clear(db),
  };
}
