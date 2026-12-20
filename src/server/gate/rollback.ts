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
// older ones are dropped as `expired` (nothing sent). Safe because the revert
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
import { GateRefusedError } from "./policy.ts";

// partial: the job was left part-way (a later request failed or a restart came in between).
// partial: a later request of a multi-request job failed after request 1 went through.
// verify_failed: every request went through but the read-back (or the PPPoE check)
// failed; the snapshot is sent back and writes stop after it.
export type RollbackReason =
  | "user"
  | "timeout"
  | "check_failed"
  | "boot"
  | "partial"
  | "verify_failed";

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
};

export type Rollback = {
  // Starts the countdown and the checks of a job that is `pending` with no
  // deadline yet (the gate calls it once the post-write lockout has cleared).
  begin(id: number): void;
  keep(id: number): WriteJobRow | undefined;
  revert(id: number, reason?: RollbackReason): Promise<WriteJobRow | undefined>;
  // Startup: reverts, drops or re-arms every pending rollback.
  resume(): Promise<void>;
  pending(): WriteJobRow[];
};

export function createRollback(deps: RollbackDeps): Rollback {
  const { db, now } = deps;
  const timers = new Map<number, ReturnType<typeof setTimeout>>();

  const clearTimer = (id: number) => {
    const t = timers.get(id);
    if (t) clearTimeout(t);
    timers.delete(id);
  };
  const audit = (job: WriteJobRow, result: string) =>
    writeAudit(db, { jobId: job.id, opcode: job.opcode, before: {}, after: {}, result, at: now() });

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

  const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms).unref?.());
  const isPending = (id: number) => writeJobsRepo.get(db, id)?.rollbackState === "pending";

  // Retried through the settle window (a re-dial takes a while). Only a step
  // that failed counts against the change; "unknown" (the Deco could not be
  // asked) never reverts, it is retried until the deadline decides.
  async function runChecks(id: number) {
    if (!deps.check) return;
    const t0 = now();
    for (;;) {
      let result: ConnectivityResult;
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
      if (!isPending(id)) return;
      writeJobsRepo.moveRollback(
        db,
        id,
        "pending",
        { rollbackCheckJson: JSON.stringify(result) },
        now(),
      );
      if (!result.ok && now() - t0 >= limits.rollbackCheckSettleMs) {
        await revert(id, "check_failed");
        return;
      }
      if (result.ok && result.steps.every((s) => s.status !== "unknown")) return;
      await sleep(limits.rollbackCheckRetryMs);
      if (!isPending(id)) return;
    }
  }

  function arm(id: number, deadline: number) {
    clearTimer(id);
    const t = setTimeout(
      () => void revert(id, "timeout").catch((e) => log.error("rollback timer failed", e)),
      Math.max(0, deadline - now()),
    );
    t.unref?.();
    timers.set(id, t);
    void runChecks(id).catch((e) => log.error("rollback check failed", e));
  }

  function begin(id: number) {
    const job = writeJobsRepo.get(db, id);
    if (!job || job.rollbackState !== "pending" || job.rollbackDeadline !== null) return;
    const deadline = now() + limits.rollbackConfirmMs;
    writeJobsRepo.moveRollback(db, id, "pending", { rollbackDeadline: deadline }, now());
    arm(id, deadline);
  }

  return {
    begin,

    keep(id) {
      // With a check wired, Keep needs its latest result to have passed: a failing or
      // unknown line is never kept (the panel and the scripts ask again).
      const now0 = writeJobsRepo.get(db, id);
      if (deps.check && now0?.rollbackState === "pending") {
        const why = keepBlocked(now0);
        if (why) throw new GateRefusedError("check_not_passed", why);
      }
      clearTimer(id);
      const job = writeJobsRepo.moveRollback(db, id, "pending", { rollbackState: "kept" }, now());
      if (job) audit(job, "rollback: kept");
      return job;
    },

    revert: (id, reason = "user") => revert(id, reason),

    pending: () => writeJobsRepo.listRollbackPending(db).filter((j) => deps.mine(j)),

    async resume() {
      for (const job of writeJobsRepo.listRollbackPending(db).filter((j) => deps.mine(j))) {
        const deadline = job.rollbackDeadline;
        // Never started (the panel went down before the lockout cleared): the
        // user has not seen the change yet, so start the countdown now.
        if (deadline === null) begin(job.id);
        else if (now() < deadline) arm(job.id, deadline);
        else if (now() - deadline <= limits.rollbackBootGraceMs) await revert(job.id, "boot");
        else {
          const row = writeJobsRepo.moveRollback(
            db,
            job.id,
            "pending",
            { rollbackState: "expired", rollbackReason: "stale" },
            now(),
          );
          if (row) audit(row, "rollback: expired while the panel was down, nothing sent");
        }
      }
    },
  };
}

// Why Keep Changes is refused for a pending job, or null when its latest connectivity
// check passed (every step known, none failed).
export function keepBlocked(job: WriteJobRow): string | null {
  const c = parseCheck(job.rollbackCheckJson);
  if (!c) return "the connectivity check has not run yet; wait for it, or Revert";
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
