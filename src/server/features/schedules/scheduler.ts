// The panel's timer for schedules. A due time is first written to schedule_runs
// (unique per schedule and time), then run one at a time through the gate. It
// waits for a busy or unreachable Deco only within limits.scheduleGraceMs, never
// sends a run twice, never catches up on old times and never reads the Deco while
// the login is locked.

import { SCHEDULE_AREAS, type RunStatus } from "../../../shared/schemas/schedules.ts";
import type { SessionStatus } from "../../deco/session.ts";
import type { Gate } from "../../gate/jobs.ts";
import { GateRefusedError } from "../../gate/policy.ts";
import { limits } from "../../limits.ts";
import { log, redact } from "../../log.ts";
import { schedulesRepo, type ScheduleRow } from "../../repos/schedulesRepo.ts";
import { writeJobsRepo } from "../../repos/writeJobsRepo.ts";
import { currentBatch } from "../clients/bulk.ts";
import { ReadsUnavailableError } from "../reads.ts";
import { liveHeld, SCHEDULE_RUNNERS, type RunDeps } from "./actions.ts";
import { nextRun, readDays } from "./nextRun.ts";

export type SchedulerDeps = RunDeps & {
  gate: Pick<Gate, "submit" | "preflight" | "settled" | "busy" | "writesStopped">;
  session: { status(): SessionStatus; probeReachable(): Promise<boolean> };
  lockout: { locked(): boolean };
  enabledAreas: readonly string[];
  // DECO_MODE. Left out: live (LIVE_SCHEDULE_ACTIONS).
  mode?: "fake" | "live";
  // One read that makes an "unreachable" session try again (the read cache never does).
  wake?: () => Promise<unknown>;
  now?: () => number;
  // Monotonic ms: a wall clock stepped back must not lengthen a run's wait.
  mono?: () => number;
  sleep?: (ms: number) => Promise<void>;
};

export type Scheduler = {
  // Claims what is due and resolves when those runs have ended (also what the timer calls).
  tick(): Promise<void>;
  start(): void;
  stop(): void;
};

type Outcome = { status: RunStatus; detail: string | null };
type Step = Outcome | { wait: string };

// Refusals that may pass by themselves.
const PASSING: ReadonlySet<string> = new Set(["busy", "writes_stopped", "draining"]);

const SESSION_WHY: Partial<Record<SessionStatus["state"], string>> = {
  login_locked: "The Deco login is locked.",
  released_for_app: "The panel is released for the Deco app.",
  app_holds_session: "The Deco app holds the session.",
  host_key_changed: "The Deco's host key changed and has not been accepted.",
  not_configured: "The panel has no Deco login set up.",
  tls_only: "The Deco cannot be reached the panel's way (TLS only).",
  reconnect_wait: "The Deco is not reachable.",
  unreachable: "The Deco is not reachable.",
};

export function createScheduler(deps: SchedulerDeps): Scheduler {
  const { db, gate, session } = deps;
  const now = deps.now ?? Date.now;
  const mono = deps.mono ?? (() => performance.now());
  const sleep =
    deps.sleep ?? ((ms: number) => new Promise<void>((r) => void setTimeout(r, ms).unref()));
  let tail: Promise<void> = Promise.resolve();
  let timer: ReturnType<typeof setInterval> | undefined;
  let stopped = false;

  // Why nothing may be sent now, without any router traffic.
  function blocker(): string | null {
    const stop = gate.writesStopped();
    if (stop) return `Writes are stopped: ${stop.reason}`;
    const s = session.status();
    const why = SESSION_WHY[s.state];
    if (why) return why;
    // Before the first login the session calls itself read-only: only a live link says.
    if (s.state === "connected" && s.readOnly) {
      return `The panel is read-only: ${s.readOnlyReason}`;
    }
    if (gate.busy() || deps.lockout.locked() || currentBatch(db)?.state === "running") {
      return "Another change was still being applied.";
    }
    return null;
  }

  function finish(runId: number, o: Outcome): void {
    schedulesRepo.updateRun(db, runId, { ...o, finishedAt: now() });
  }

  // Counts failures; too many in a row pause the schedule, with the reason.
  function count(row: ScheduleRow, o: Outcome): void {
    const current = schedulesRepo.get(db, row.id);
    if (!current || current.revision !== row.revision) return;
    if (o.status === "done" || o.status === "already_so") {
      schedulesRepo.update(db, row.id, { failures: 0 });
    } else if (o.status === "failed") {
      const failures = current.failures + 1;
      schedulesRepo.update(db, row.id, {
        failures,
        ...(failures >= limits.scheduleMaxFailures && {
          enabled: false,
          nextRunAt: null,
          pausedReason: `Paused after ${failures} failed runs in a row. Last: ${o.detail}`,
        }),
      });
    }
  }

  const changed = (row: ScheduleRow) => {
    const current = schedulesRepo.get(db, row.id);
    return !current?.enabled || current.revision !== row.revision;
  };

  // The one read for an "unreachable" session, only when nothing else is going on
  // and the control port takes a bare connection (no login).
  async function wake(): Promise<void> {
    const clear = () => !gate.writesStopped() && !gate.busy() && !deps.lockout.locked();
    if (session.status().state !== "unreachable" || !clear()) return;
    if (!(await session.probeReachable()) || !clear()) return;
    await deps.wake?.().catch(() => undefined);
  }

  async function attempt(
    row: ScheduleRow,
    runId: number,
    late: () => boolean,
    // Set once the gate has taken the write: from then on nothing is retried.
    taken: { yes: boolean },
  ): Promise<Step> {
    // The gate as this run sees it. The actions read the Deco before they submit,
    // so everything is checked again here, with no await before the real submit.
    const submit: Gate["submit"] = (spec) => {
      const why =
        (stopped && "The panel is stopping.") ||
        (changed(row) && "The schedule was changed before it ran.") ||
        (late() && "The Deco was too slow to answer.") ||
        blocker();
      if (why) throw new GateRefusedError("busy", why);
      // Marked first: after a restart this run is never sent again.
      schedulesRepo.updateRun(db, runId, { status: "sending" });
      const submitted = gate.submit(spec);
      taken.yes = true;
      return submitted;
    };
    const guarded = {
      ...deps,
      gate: { submit, preflight: (area: string) => gate.preflight(area) },
    };
    const plan = await SCHEDULE_RUNNERS[row.action](guarded, row);
    // The reads took time (and may have logged in): look again.
    const why = blocker();
    if (why) return { wait: why };
    if (plan.kind === "already") return { status: "already_so", detail: null };
    if (plan.kind === "skip") return { status: "skipped", detail: plan.why };
    if (plan.kind === "refuse") return { status: "failed", detail: plan.why };
    const started = await plan.send();
    if (!started.ok) {
      if (PASSING.has(started.reason ?? "")) {
        schedulesRepo.updateRun(db, runId, { status: "pending" });
        return { wait: started.error };
      }
      if (started.reason === "already_blocked" || started.reason === "unchanged") {
        return { status: "already_so", detail: null };
      }
      return { status: "failed", detail: started.error };
    }
    schedulesRepo.updateRun(db, runId, { jobId: started.jobId });
    const job = (await started.finished).at(-1)!;
    if (job.state === "done") return { status: "done", detail: null };
    return { status: "failed", detail: job.error ?? "The write failed." };
  }

  async function execute(row: ScheduleRow, runId: number, late: () => boolean): Promise<void> {
    const end = (o: Outcome) => {
      finish(runId, o);
      count(row, o);
    };
    // Before any read, wake or login.
    if (liveHeld(deps.mode, row.action)) {
      return end({
        status: "skipped",
        detail: "Schedules don't run on your Deco yet. Nothing was sent.",
      });
    }
    let waiting = "Another change was still being applied.";
    const taken = { yes: false };
    // Stopping leaves the run unfinished: the next start closes it, unsent.
    while (!stopped) {
      if (changed(row)) {
        return end({ status: "skipped", detail: "The schedule was changed before it ran." });
      }
      if (!deps.enabledAreas.includes(SCHEDULE_AREAS[row.action])) {
        return end({
          status: "skipped",
          detail: `Writes for "${SCHEDULE_AREAS[row.action]}" are off (DECO_WRITES).`,
        });
      }
      if (late()) return end({ status: "skipped", detail: waiting });
      try {
        // One at a time: the job before this one must have left the gate's queue.
        await gate.settled();
        if (late()) continue;
        await wake();
        const why = blocker();
        const step = why ? { wait: why } : await attempt(row, runId, late, taken);
        if (!("wait" in step)) return end(step);
        waiting = step.wait;
      } catch (err) {
        if (taken.yes) {
          log.error("schedule run failed after sending", redact(err));
          return end({
            status: "unknown",
            detail: "The change was sent but its outcome was not recorded: check the Deco.",
          });
        }
        if (!(err instanceof ReadsUnavailableError)) {
          log.error("schedule run failed", redact(err));
          return end({ status: "failed", detail: "The run failed; see the panel's log." });
        }
        waiting = "The Deco could not be read.";
      }
      await sleep(limits.scheduleRetryMs);
    }
  }

  // A run row for one due schedule, then its next time.
  function claimOne(row: ScheduleRow, t: number): void {
    const days = readDays(row);
    if (!days) {
      schedulesRepo.update(db, row.id, {
        enabled: false,
        nextRunAt: null,
        pausedReason: "Paused: its saved settings can't be read. Delete it and add it again.",
      });
      return;
    }
    const dueAt = row.nextRunAt!;
    const missed = t - dueAt > limits.scheduleGraceMs;
    const run = schedulesRepo.insertRun(db, {
      scheduleId: row.id,
      dueAt,
      ...(missed && {
        status: "missed",
        detail: "The panel was not running then. Nothing was sent.",
        finishedAt: t,
      }),
    });
    const after = Math.max(dueAt, t - limits.scheduleGraceMs);
    schedulesRepo.update(db, row.id, {
      nextRunAt: nextRun(days, row.minutes, row.zone, after),
    });
    if (!run || missed) return;
    const deadline = dueAt + limits.scheduleGraceMs;
    const monoDeadline = mono() + (deadline - t);
    const late = () => now() > deadline || mono() > monoDeadline;
    tail = tail
      .then(() => execute(row, run.id, late))
      .catch((err) => log.error("schedule run failed", redact(err)));
  }

  function claim(): void {
    const t = now();
    for (const row of schedulesRepo.due(db, t)) {
      try {
        claimOne(row, t);
      } catch (err) {
        // One bad row must not hold back the others.
        log.error("checking a schedule failed", redact(err));
      }
    }
  }

  // Runs a restart cut off. None is sent again.
  function recover(): void {
    for (const run of schedulesRepo.unfinishedRuns(db)) {
      if (run.status === "pending") {
        finish(run.id, {
          status: "skipped",
          detail: "The panel restarted before this was sent.",
        });
      } else if (run.jobId !== null && writeJobsRepo.get(db, run.jobId)?.state === "done") {
        finish(run.id, { status: "done", detail: null });
      } else {
        finish(run.id, {
          status: "unknown",
          detail: "The panel restarted while sending. It was not sent again: check the Deco.",
        });
      }
    }
  }

  function tick(): Promise<void> {
    try {
      claim();
    } catch (err) {
      log.error("checking schedules failed", redact(err));
    }
    return tail;
  }

  return {
    tick,
    start() {
      if (timer) return;
      stopped = false;
      recover();
      void tick();
      timer = setInterval(() => void tick(), limits.scheduleTickMs);
      timer.unref?.();
    },
    stop() {
      stopped = true;
      if (timer) clearInterval(timer);
      timer = undefined;
    },
  };
}
