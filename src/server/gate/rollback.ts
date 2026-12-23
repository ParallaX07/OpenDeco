// Apply-with-rollback. A watched write (registry `rollback`) is set `pending` in
// the same update that marks it done; the countdown (limits.rollbackConfirmMs)
// and the checks start only once the post-write lockout has cleared. The job
// waits for Keep Changes: pending -> kept | reverted | revert_failed |
// expired. A connectivity check runs at once (retried through the settle
// window); a failed check, Revert, or no answer by the deadline calls
// `revert`, which sends the snapshot back as its own gated job. The deadline is
// stored on the job row, so it survives a restart (resume()).
//
// Restore on boot: a pending rollback that expired while the server was down
// is still reverted if it expired no more than limits.rollbackBootGraceMs ago;
// older ones are dropped as `expired` (nothing sent) and writes stop. A pending
// job with no deadline yet is judged the same way, by its age since it was sent. Safe because the revert
// is an ordinary gated job: policy checks, a fresh snapshot, the same Deco
// (mode, host key, firmware) and a precondition that the changed fields still
// hold the value the write set, so a setting changed since is never overwritten.

import {
  connectivityResultSchema,
  type ConnectivityResult,
} from "../../shared/schemas/connectivity.ts";
import type { Db } from "../db/client.ts";
import { limits } from "../limits.ts";
import { log } from "../log.ts";
import { writeJobsRepo, type WriteJobRow } from "../repos/writeJobsRepo.ts";
import { writeAudit } from "./audit.ts";
import { weakIpv6Shapes } from "./ipv6Body.ts";
import { GateRefusedError } from "./policy.ts";

// partial: the job was left part-way (a later request failed or a restart came in between).
// partial: a later request of a multi-request job failed after request 1 went through.
// verify_failed: every request went through but the read-back (or the PPPoE check)
// failed; the snapshot is sent back and writes stop after it.
// How long a watched job gets: IPV6_SET (and its reverts) has longer windows,
// because a new IPv6 session can take the ISP a minute or more to come up. An IPV6_SET
// that sends a PPPoE login of its own (`ownAccount`) gets the generic, shorter windows:
// a wrong login retried at the ISP for minutes risks the account being blocked.
export function rollbackWindows(
  name: string | undefined,
  ownAccount = false,
): { confirmMs: number; settleMs: number } {
  if (name === "IPV6_SET" && !ownAccount) {
    return { confirmMs: limits.ipv6RollbackConfirmMs, settleMs: limits.ipv6RollbackCheckSettleMs };
  }
  // LAN IP and DHCP server: the Deco applies them late, so Keep is asked only after the late-apply check.
  if (name === "LAN_IP_SET" || name === "DHCP_SET") {
    return { confirmMs: limits.lanRollbackConfirmMs, settleMs: limits.rollbackCheckSettleMs };
  }
  return { confirmMs: limits.rollbackConfirmMs, settleMs: limits.rollbackCheckSettleMs };
}

// Whether an IPV6_SET job sent a PPPoE login of its own: any request with wan.user_info
// (the stored copy keeps the key, with the password taken out).
export function sentPppoeLogin(job: Pick<WriteJobRow, "name" | "requestJson" | "leadJson">) {
  if (job.name !== "IPV6_SET") return false;
  const requests: unknown[] = [
    ...(job.leadJson ? (JSON.parse(job.leadJson) as unknown[]) : []),
    JSON.parse(job.requestJson),
  ];
  return requests.some((r) => {
    const wan = (r as { params?: { wan?: unknown } } | null)?.params?.wan;
    return wan !== null && typeof wan === "object" && "user_info" in wan;
  });
}

// The Deco applies LAN_IP_SET and DHCP_SET late (up to ~180 s after its reply), so a Keep is not
// accepted before lanLateApplyWaitMs after the first send. Milliseconds still to wait (0: none).
export const LAN_LATE_WRITES: ReadonlySet<string> = new Set(["LAN_IP_SET", "DHCP_SET"]);
// Without a send time (a row from before it was stored) it is the countdown start (deadline
// minus the job's confirm window) + lanLateApplyWaitMs: never sooner than that after the send,
// since the countdown starts after it. With neither, never (Infinity): Keep is refused.
export function lanKeepOpensAt(job: WriteJobRow): number | null {
  if (!LAN_LATE_WRITES.has(job.name)) return null;
  if (job.firstSentAt !== null) return job.firstSentAt + limits.lanLateApplyWaitMs;
  return job.rollbackDeadline === null
    ? Infinity
    : job.rollbackDeadline - jobWindows(job).confirmMs + limits.lanLateApplyWaitMs;
}

// Milliseconds Keep is still refused for (0: none; Infinity: no time to count from).
export function lanKeepWaitMs(job: WriteJobRow, at: number = Date.now()): number {
  const opens = lanKeepOpensAt(job);
  return opens === null ? 0 : Math.max(0, opens - at);
}

// The windows a job row gets.
export const jobWindows = (job: Pick<WriteJobRow, "name" | "requestJson" | "leadJson">) =>
  rollbackWindows(job.name, sentPppoeLogin(job));

// Why writes stop after any revert of an IPV6_SET that sent its own PPPoE login: the same
// (maybe wrong) credentials must not be resent at once.
export const PPPOE_LOGIN_REVERTED =
  "an IPv6 PPPoE login was sent and not kept; confirm the credentials with the ISP before trying again";

// Why writes stop when an IPV6_SET that sent its own PPPoE login was neither kept nor reverted:
// its watch expired past the boot grace while the panel was down (nothing is sent back).
export const PPPOE_LOGIN_EXPIRED =
  "an IPv6 PPPoE login was neither kept nor reverted (the panel was down past its watch, nothing was sent back); confirm the credentials with the ISP and check the Deco before trying again";

// Why writes stop when a change was neither kept nor reverted because the panel was off too long.
export const unconfirmedChange = (job: Pick<WriteJobRow, "id" | "name">) =>
  `a change was left unconfirmed while the panel was off: job ${job.id} ${job.name}; check it in the Deco app, then clear the stop`;

// Sent longer ago than the boot grace: after a restart nothing is sent for it and no watch starts.
// updatedAt stands in for a row with no send time.
export const sentTooLongAgo = (job: Pick<WriteJobRow, "firstSentAt" | "updatedAt">, at: number) =>
  at - (job.firstSentAt ?? job.updatedAt) > limits.rollbackBootGraceMs;

export type RollbackReason =
  | "user"
  | "timeout"
  | "check_failed"
  | "boot"
  | "partial"
  | "verify_failed"
  | "unverified";

export type RollbackDeps = {
  db: Db;
  now: () => number;
  // Absent: the countdown still runs, with no check.
  check?: () => Promise<ConnectivityResult>;
  // Only this Deco's jobs (a job from the other DECO_MODE is left alone).
  mine(job: WriteJobRow): boolean;
  // Sends the restore as its own job. Throws if it could not be queued.
  revert(job: WriteJobRow, reason: RollbackReason): Promise<void>;
  // The revert could not even be queued: the Deco keeps the changed settings.
  onRevertFailed(job: WriteJobRow, why: string): void;
  // Resume dropped a pending rollback as expired (nothing sent): the Deco keeps the change.
  onExpired?(job: WriteJobRow): void;
};

export type Rollback = {
  // Starts the countdown and the checks of a job that is `pending` with no
  // deadline yet (the gate calls it once the post-write lockout has cleared).
  begin(id: number): void;
  keep(id: number): WriteJobRow | undefined;
  // Throws the refusal keep() would (late-apply wait, connectivity check) without keeping.
  keepAllowed(id: number): void;
  revert(id: number, reason?: RollbackReason): Promise<WriteJobRow | undefined>;
  // Startup: reverts, drops or re-arms every pending rollback.
  resume(): Promise<void>;
  pending(): WriteJobRow[];
  dispose(): void;
};

export function createRollback(deps: RollbackDeps): Rollback {
  const { db, now } = deps;
  const timers = new Map<number, ReturnType<typeof setTimeout>>();

  // The live check loop of each armed job: Keep, Revert and dispose() drop it, wake its
  // sleep and stop it before it touches the database again.
  const watches = new Map<number, { stop: () => void }>();

  const clearTimer = (id: number) => {
    const t = timers.get(id);
    if (t) clearTimeout(t);
    timers.delete(id);
    watches.get(id)?.stop();
    watches.delete(id);
  };
  const audit = (job: WriteJobRow, result: string) =>
    writeAudit(db, { jobId: job.id, opcode: job.opcode, before: {}, after: {}, result, at: now() });

  // Drops a pending rollback as expired: nothing is sent.
  function expire(id: number) {
    const row = writeJobsRepo.moveRollback(
      db,
      id,
      "pending",
      { rollbackState: "expired", rollbackReason: "stale" },
      now(),
    );
    if (!row) return;
    audit(row, "rollback: expired while the panel was down, nothing sent");
    deps.onExpired?.(row);
  }

  async function revert(id: number, reason: RollbackReason) {
    clearTimer(id);
    const job = writeJobsRepo.moveRollback(
      db,
      id,
      "pending",
      { rollbackState: "reverted", rollbackReason: reason },
      now(),
    );
    if (!job) return undefined; // kept or reverted already
    audit(job, `rollback: reverting (${reason})`);
    try {
      await deps.revert(job, reason);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      log.error(`rollback of job ${id} could not be sent: ${msg}`);
      const failed = writeJobsRepo.update(
        db,
        id,
        {
          rollbackState: "revert_failed",
          error: `the revert was not sent: ${msg}`.slice(0, limits.jobErrorMaxChars),
        },
        now(),
      );
      deps.onRevertFailed(failed, msg);
      return failed;
    }
    return writeJobsRepo.get(db, id);
  }

  const isPending = (id: number) => writeJobsRepo.get(db, id)?.rollbackState === "pending";

  // Checked every rollbackCheckRetryMs until Keep, Revert or the deadline, so Keep always
  // sees a fresh result. A failure reverts once it has lasted the settle window (counted
  // from the start, or from the last full pass when the line drops later). Only a step
  // that failed counts against the change; "unknown" (the Deco could not be asked) never
  // reverts, it is retried until the deadline decides.
  async function runChecks(id: number, watch: { stopped: boolean }) {
    if (!deps.check) return;
    const row = writeJobsRepo.get(db, id);
    if (!row) return;
    const { settleMs } = jobWindows(row);
    let failingSince: number | null = now();
    for (;;) {
      let result: ConnectivityResult;
      const startedAt = now();
      try {
        result = await deps.check();
      } catch (err) {
        result = {
          checkedAt: now(),
          ok: true,
          steps: [
            {
              step: "deco_internet",
              status: "unknown",
              detail: `The check could not run: ${err instanceof Error ? err.message : "error"}`,
            },
          ],
        };
      }
      if (watch.stopped || !isPending(id)) return;
      // Stamped with the rollback's own clock. Keep judges its age from startedAt: what the
      // check read from the Deco can be as old as its start, not its end.
      writeJobsRepo.moveRollback(
        db,
        id,
        "pending",
        { rollbackCheckJson: JSON.stringify({ ...result, startedAt, checkedAt: now() }) },
        now(),
      );
      const passed = result.ok && result.steps.every((s) => s.status !== "unknown");
      if (passed) failingSince = null;
      else if (!result.ok) {
        failingSince ??= now();
        if (now() - failingSince >= settleMs) {
          await revert(id, "check_failed");
          return;
        }
      }
      await sleepWatch(id, watch);
      if (watch.stopped || !isPending(id)) return;
    }
  }

  function sleepWatch(id: number, watch: { stopped: boolean }) {
    return new Promise<void>((resolve) => {
      const t = setTimeout(resolve, limits.rollbackCheckRetryMs);
      t.unref?.();
      watches.set(id, {
        stop: () => {
          watch.stopped = true;
          clearTimeout(t);
          resolve();
        },
      });
    });
  }

  function arm(id: number, deadline: number) {
    clearTimer(id);
    const t = setTimeout(
      () => void revert(id, "timeout").catch((e) => log.error("rollback timer failed", e)),
      Math.max(0, deadline - now()),
    );
    t.unref?.();
    timers.set(id, t);
    const watch = { stopped: false };
    watches.set(id, { stop: () => (watch.stopped = true) });
    void runChecks(id, watch).catch((e) => log.error("rollback check failed", e));
  }

  function begin(id: number) {
    const job = writeJobsRepo.get(db, id);
    if (!job || job.rollbackState !== "pending" || job.rollbackDeadline !== null) return;
    const deadline = now() + jobWindows(job).confirmMs;
    writeJobsRepo.moveRollback(db, id, "pending", { rollbackDeadline: deadline }, now());
    arm(id, deadline);
  }

  function keepAllowed(id: number) {
    // With a check wired, Keep needs its latest result to have passed: a failing or
    // unknown line is never kept (the panel and the scripts ask again).
    const now0 = writeJobsRepo.get(db, id);
    const wait = now0?.rollbackState === "pending" ? lanKeepWaitMs(now0, now()) : 0;
    if (now0 && wait > 0) {
      throw new GateRefusedError(
        "lan_not_settled",
        wait === Infinity
          ? "the Deco may still be applying this change and its send time is not known: Revert"
          : `the Deco may still be applying this change: Keep opens in ${Math.ceil(wait / 1000)} s (Revert is always possible)`,
      );
    }
    if (deps.check && now0?.rollbackState === "pending") {
      const why = keepBlocked(now0, now());
      if (why) throw new GateRefusedError("check_not_passed", why);
    }
  }

  return {
    begin,

    keepAllowed,

    keep(id) {
      keepAllowed(id);
      clearTimer(id);
      const job = writeJobsRepo.moveRollback(db, id, "pending", { rollbackState: "kept" }, now());
      if (job) audit(job, `rollback: kept${deps.check ? keptUntested(job) : ""}`);
      return job;
    },

    revert: (id, reason = "user") => revert(id, reason),

    // Stops every timer and check loop. Scripts call it before they close the database.
    dispose() {
      for (const id of [...timers.keys(), ...watches.keys()]) clearTimer(id);
    },

    pending: () => writeJobsRepo.listRollbackPending(db).filter((j) => deps.mine(j)),

    async resume() {
      for (const job of writeJobsRepo.listRollbackPending(db).filter((j) => deps.mine(j))) {
        const deadline = job.rollbackDeadline;
        // Never started (the panel went down before the lockout cleared): the
        // user has not seen the change yet, so start the countdown now, unless
        // it was sent so long ago that they have been living with it.
        if (deadline === null) {
          if (sentTooLongAgo(job, now())) expire(job.id);
          else begin(job.id);
        } else if (now() < deadline) arm(job.id, deadline);
        else if (now() - deadline <= limits.rollbackBootGraceMs) await revert(job.id, "boot");
        else expire(job.id);
      }
    },
  };
}

// For the audit row of a Keep: an IPV6_SET whose body shapes are below m4-verified (the user
// accepted them) read back equal, passed the connectivity check and was kept. That is the
// evidence a shape needs to be promoted; the grade is never raised in code, only by hand with
// the evidence in docs/capabilities.md. Empty for any other job.
export function keptUntested(job: WriteJobRow): string {
  if (job.name !== "IPV6_SET" || job.state !== "done") return "";
  const requests: unknown[] = [
    ...(job.leadJson ? (JSON.parse(job.leadJson) as unknown[]) : []),
    JSON.parse(job.requestJson),
  ];
  const weak = new Set(
    requests.flatMap((r) =>
      weakIpv6Shapes(r !== null && typeof r === "object" ? (r as { params?: unknown }).params : r),
    ),
  );
  return weak.size === 0
    ? ""
    : `; untested IPV6_SET shapes ran: ${[...weak].join(", ")} (read back equal, connectivity check passed, kept by the user)`;
}

// Why Keep Changes is refused for a pending job, or null when its latest connectivity
// check passed (every step known, none failed) and is fresh: it started less than
// rollbackKeepFreshMs ago (a slow check's Deco read is as old as its start, not its end), so
// a pass from before the line dropped is never kept. A check with no start time is never fresh.
export function keepBlocked(job: WriteJobRow, at: number = Date.now()): string | null {
  const c = parseCheck(job.rollbackCheckJson);
  if (!c) return "the connectivity check has not run yet; wait for it, or Revert";
  if (c.startedAt === undefined || at - c.startedAt >= limits.rollbackKeepFreshMs) {
    return "the last connectivity check is too old; wait for the next one, or Revert";
  }
  if (!c.ok) return "the connectivity check fails; Revert, or wait for the automatic revert";
  if (c.steps.some((s) => s.status === "unknown")) {
    return "the connectivity check could not reach the Deco yet; wait for it, or Revert";
  }
  return null;
}

export const parseCheck = (json: string | null): ConnectivityResult | null => {
  if (!json) return null;
  const r = connectivityResultSchema.safeParse(JSON.parse(json));
  return r.success ? r.data : null;
};
