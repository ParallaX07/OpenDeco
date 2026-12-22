// The watched-write helpers of the live scripts (the live:ipv4 pattern): the connectivity
// check the gate's rollback runs, and the Keep / Revert prompt. A failed check, a
// "revert" answer or no answer sends the gate's snapshot back (gate/rollback.ts).

import {
  runConnectivityCheck,
  type Probe,
} from "../../../src/server/features/connectivity/connectivity.ts";
import type { Db } from "../../../src/server/db/client.ts";
import type { RouterPort } from "../../../src/server/deco/port.ts";
import type { Gate } from "../../../src/server/gate/jobs.ts";
import type { Lockout } from "../../../src/server/gate/lockout.ts";
import { GateRefusedError, policyRepo } from "../../../src/server/gate/policy.ts";
import { parseCheck, rollbackWindows } from "../../../src/server/gate/rollback.ts";
import { limits } from "../../../src/server/limits.ts";
import { writeJobsRepo } from "../../../src/server/repos/writeJobsRepo.ts";
import { ipv4Down } from "./ipv4State.ts";

// Never a new login, and not while the post-write lock runs.
// `freshLogin`: the gate's one guarded retry after a revert (never a retried failed login).
export const liveConnectivityCheck =
  (port: RouterPort, lockout: Lockout, probe: Probe) => (opts?: { freshLogin?: boolean }) =>
    runConnectivityCheck({
      readInternet: async () => {
        if (lockout.locked()) throw new Error("the Deco is locked after the write");
        return port.read("INTERNET_GET", { existingLinkOnly: !opts?.freshLogin });
      },
      probe,
    });

// The latest connectivity check of a watched job, one line ("not run yet" before it).
export function checkLine(job: { rollbackCheckJson: string | null } | undefined): string {
  const c = parseCheck(job?.rollbackCheckJson ?? null);
  if (!c) return "not run yet";
  const steps = c.steps.map((s) => `${s.step} ${s.status}`).join(", ");
  return `${c.ok && c.steps.every((s) => s.status !== "unknown") ? "passed" : "not passed"} (${steps})`;
}

// What is left of the Keep window (the whole window when the countdown has no deadline yet).
const remainingMs = (job: { name: string; rollbackDeadline: number | null } | undefined) =>
  job?.rollbackDeadline != null
    ? Math.max(0, job.rollbackDeadline - Date.now())
    : rollbackWindows(job?.name).confirmMs;

export type Ask = (question: string, signal?: AbortSignal) => Promise<string>;

const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

export type WatchOutcome = {
  state: string | null;
  reason: string | null;
  // The pre-change state was sent back, the revert job is done, the line is up and
  // no stop was set during the run.
  reverted: boolean;
  // Why the run must STOP (revert failed, not done, or the line is not up), else null.
  problem: string | null;
};

// Asks Keep or Revert for a watched job and waits for the gate's decision. An
// unclear answer or none leaves it to the gate's timer, which reverts. `forceRevert`
// skips the question (the run cannot judge the change, so it is undone). After any
// revert the job it names (rollbackJobId) must be `done` and INTERNET_GET, re-read
// by `readInternet`, must show IPv4 connected and online; else `problem` says why.
// A stop set during the run (a live script refuses to start while one is set) is
// always a problem. A "revert" that would turn IPv6 on asks once more, naming the
// 19 Dec 2026 outage, and needs the IPv6 word.
export async function keepOrRevert(o: {
  db: Db;
  gate: Pick<Gate, "keepChanges" | "revertChanges" | "settled">;
  jobId: number;
  ask: Ask;
  print: (line: string) => void;
  readInternet: () => Promise<unknown>;
  forceRevert?: boolean;
  // What an unanswered question does, when it is not a revert.
  noAnswer?: string;
}): Promise<WatchOutcome> {
  const { db, gate, jobId, ask, print } = o;
  const row = () => writeJobsRepo.get(db, jobId);
  if (row()?.rollbackState === "pending" && o.forceRevert) {
    await gate.revertChanges(jobId);
  } else if (row()?.rollbackState === "pending") {
    print(
      `Keep these changes or revert? Answer "keep" or "revert" within ${Math.round(remainingMs(row()) / 1000)} s; ${o.noAnswer ?? "no answer reverts"}.`,
    );
    print(`Latest check: ${checkLine(row())}`);
    const ctl = new AbortController();
    const answer = ask("keep / revert: ", ctl.signal).catch(() => "");
    const gone = (async () => {
      while (row()?.rollbackState === "pending") {
        await new Promise((r) => setTimeout(r, limits.liveKeepPollMs));
      }
      return null;
    })();
    let said = await Promise.race([answer, gone]);
    ctl.abort();
    // Keep only once the latest check has passed: a failing or unknown line is shown
    // and the question asked again, until the answer is accepted or the gate decides.
    while (
      said !== null &&
      row()?.rollbackState === "pending" &&
      said.trim().toLowerCase() === "keep"
    ) {
      try {
        await gate.keepChanges(jobId);
        break;
      } catch (err) {
        if (
          !(err instanceof GateRefusedError) ||
          !["check_not_passed", "lan_not_settled", "lan_changed"].includes(err.reason)
        ) {
          throw err;
        }
        print(`Not kept: ${err.message}. Latest check: ${checkLine(row())}`);
        // Let the next check land before asking again (an instant answer would spin).
        await new Promise((r) => setTimeout(r, limits.liveKeepPollMs));
        const again = new AbortController();
        said = await Promise.race([ask("keep / revert: ", again.signal).catch(() => ""), gone]);
        again.abort();
      }
    }
    if (said !== null && row()?.rollbackState === "pending") {
      const a = said.trim().toLowerCase();
      if (a === "keep") {
        // kept above
      } else if (a === "revert") {
        try {
          await gate.revertChanges(jobId, { pressed: true });
        } catch (err) {
          if (!(err instanceof GateRefusedError) || err.reason !== "unconfirmed") throw err;
          print(err.message);
          const word = (
            await o
              .ask(
                "Reverting turns IPv6 on; on 19 Dec 2026 that took the internet down. Type ipv6 to revert anyway: ",
              )
              .catch(() => "")
          ).trim();
          if (row()?.rollbackState === "pending" && word === "ipv6") {
            await gate.revertChanges(jobId, { confirm: word });
          } else {
            print("not reverted; the gate's timer decides (it never turns IPv6 on by itself)");
            await gone;
          }
        }
      } else {
        print("not understood; the gate's timer decides");
        await gone;
      }
    }
  }
  // Also when the gate decided before this was reached (a failed check): its undo may still run.
  await gate.settled();
  const final = row();
  const state = final?.rollbackState ?? null;
  const out: WatchOutcome = {
    state,
    reason: final?.rollbackReason ?? null,
    reverted: false,
    problem: null,
  };
  const stopped = policyRepo.stopped(db);
  if (stopped) {
    out.problem = `writes were stopped during the run (job ${stopped.jobId}: ${stopped.reason}); check the Deco app`;
  } else if (state === "revert_failed") {
    out.problem = `the revert failed (${final?.error ?? "no detail"}); check the Deco app`;
  } else if (state === "reverted" || state === "expired") {
    // "reverted" is only a claim until the revert job it names has finished as done.
    const undo =
      final?.rollbackJobId == null ? undefined : writeJobsRepo.get(db, final.rollbackJobId);
    if (!undo || undo.state !== "done") {
      out.problem = `the revert did not finish as done (${undo ? `job ${undo.id}: ${undo.state}` : "no revert job"}); check the Deco app`;
    } else {
      try {
        const net = await o.readInternet();
        const v4 = isObj(net) && isObj(net.ipv4) ? net.ipv4 : {};
        if (v4.dial_status !== "connected" || v4.inet_status !== "online") {
          out.problem = `${ipv4Down("after the revert", v4)}; check the Deco app`;
        } else out.reverted = true;
      } catch (err) {
        out.problem = `the reads after the revert failed (${err instanceof Error ? err.message : "error"}); check the Deco app`;
      }
    }
  }
  return out;
}
