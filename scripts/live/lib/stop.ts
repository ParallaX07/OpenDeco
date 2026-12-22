// Shared by every live script that can send a write: a run that ends STOPPED after
// any write was queued must really stop the gate (policyRepo.stop, the same persisted
// stop the gate sets itself), not just print that it did. On 19 Dec 2026 a script
// printed "writes are stopped" while the gate's stop was not set.
//
//   const haltIfSent = stopAfterSend(db, now, () => gate.createdIds());   // before the first write
//   const stop = (why) => { exitCode = 1; print(`STOPPED: ${why}`); const l = haltIfSent(why); if (l) print(l); };
//   ...
//   finally { await settleRun({ gate, halt: haltIfSent, print }); await session.close(); const l = haltIfSent.flush(); if (l) print(l); }
//
// "Sent" is any job this run queued (a job the gate refused before sending also
// counts: stopping then is the safe side). A stop that is already set is kept.

import type { Db } from "../../../src/server/db/client.ts";
import { policyRepo } from "../../../src/server/gate/policy.ts";
import { redact } from "../../../src/server/log.ts";
import type { Gate } from "../../../src/server/gate/jobs.ts";
import {
  IN_FLIGHT,
  writeJobsRepo,
  type WriteJobRow,
} from "../../../src/server/repos/writeJobsRepo.ts";

// Returns the line to print when it stopped writes now, else null (nothing was
// queued by this run, or writes were already stopped). While any job of this run is
// in flight or a rollback of it is pending the stop is held back: the gate refuses
// every write once writes are stopped, its own revert included. `.flush()` (in the
// `finally`, after `await gate.settled()`) rechecks and applies a held stop once
// nothing of this run is moving.
export type HaltIfSent = ((why: string) => string | null) & {
  flush(): string | null;
  // This run's jobs (made after the run started), oldest first.
  mine(): WriteJobRow[];
  // Something that is not a gate job was (or may have been) sent: stop for it too (job 0).
  alsoWhen(sent: () => boolean): void;
  // The run is over and nothing more will revert: every change of this run still
  // waiting for Keep or Revert becomes revert_failed (so no boot revert acts on it
  // later), and the stop is set now, whatever is still held.
  force(why: string): string | null;
};

const moving = (j: WriteJobRow) => IN_FLIGHT.includes(j.state) || j.rollbackState === "pending";

// `ids`: the jobs of this run's gate (gate.createdIds), so a panel server's jobs in the
// same database are never counted, reverted, failed or stopped on. Every live script
// passes it (a test scans for it); without it, every job after the baseline counts.
export function stopAfterSend(
  db: Db,
  now: () => number = Date.now,
  ids?: () => ReadonlySet<number>,
): HaltIfSent {
  const baseline = writeJobsRepo.latestId(db);
  const mine = () => {
    const rows = writeJobsRepo.listAfter(db, baseline);
    if (!ids) return rows;
    const own = ids();
    return rows.filter((j) => own.has(j.id));
  };
  let held: string | null = null;
  let outsideGate = () => false;
  const apply = (why: string): string | null => {
    const last = mine().at(-1);
    if ((!last && !outsideGate()) || policyRepo.stopped(db)) return null;
    const jobId = last?.id ?? 0;
    policyRepo.stop(db, {
      reason: redact(`live script stopped: ${why}`).slice(0, 500),
      jobId,
      at: now(),
    });
    return `Writes stopped in the panel (job ${jobId}); clear it there once the Deco is checked.`;
  };
  const waitingLine = (ids: number[]) =>
    `Writes will be stopped once job ${ids.join(", ")} has finished (a revert must not be refused).`;
  const halt = (why: string): string | null => {
    const waiting = mine().filter(moving);
    if (waiting.length === 0) return apply(why);
    held ??= why;
    return waitingLine(waiting.map((j) => j.id));
  };
  const force = (why: string): string | null => {
    for (const j of mine()) {
      if (j.rollbackState !== "pending") continue;
      writeJobsRepo.update(
        db,
        j.id,
        {
          rollbackState: "revert_failed",
          error: redact(
            `${j.error ? `${j.error}; ` : ""}not reverted when the run ended: ${why}`,
          ).slice(0, 500),
        },
        now(),
      );
    }
    held = null;
    return apply(why);
  };
  return Object.assign(halt, {
    alsoWhen: (sent: () => boolean) => void (outsideGate = sent),
    mine,
    force,
    flush: () => {
      if (held === null) return null;
      const waiting = mine().filter(moving);
      // Still moving: keep it held (the caller settles and flushes again, or the
      // interrupt handler reverts first). Applying it now would refuse the revert.
      if (waiting.length > 0) return waitingLine(waiting.map((j) => j.id));
      const why = held;
      held = null;
      return apply(why);
    },
  });
}

// Reverts every change of this run still waiting for Keep or Revert (a revert is a
// gated write, so it goes before the stop), lets the gate settle, and repeats until
// nothing of this run is pending or in flight. A revert the gate refuses (one that would
// turn IPv6 on needs the user's word) is not retried: that change stays pending, and the
// caller's stop covers it.
async function revertAndSettle(o: {
  gate: Pick<Gate, "revertChanges" | "settled">;
  halt: HaltIfSent;
  print: (line: string) => void;
}): Promise<void> {
  const tried = new Set<number>();
  // A row still in flight after a settle with nothing new to revert is not this
  // gate's (a crashed earlier run): waiting again would never end.
  let stalled = false;
  for (;;) {
    try {
      await o.gate.settled();
    } catch {
      // settled() never rejects; the stop after this is the safe side anyway
    }
    // This run's live jobs (the live database holds only live ones; checked anyway).
    const rows = o.halt.mine().filter((j) => j.mode === "live");
    const toRevert = rows.filter((j) => j.rollbackState === "pending" && !tried.has(j.id));
    const inFlight = rows.some((j) => IN_FLIGHT.includes(j.state));
    if (toRevert.length === 0 && (!inFlight || stalled)) return;
    stalled = toRevert.length === 0;
    for (const j of toRevert) {
      tried.add(j.id);
      o.print(`job ${j.id} still waits for Keep or Revert: reverting it`);
      try {
        await o.gate.revertChanges(j.id);
      } catch (err) {
        o.print(
          `job ${j.id} was not reverted: ${redact(err instanceof Error ? err.message : err)}`,
        );
      }
    }
  }
}

// The end of a run, in its `finally`, while the session and the database are open:
// every job it queued (an undo included) finishes first. A change of this run that
// still waits for Keep or Revert is reverted (the run is over, nobody answers it),
// and then writes stop. Call before `haltIfSent.flush()` and `session.close()`.
export async function settleRun(o: {
  gate: Pick<Gate, "revertChanges" | "settled"> & Partial<Pick<Gate, "dispose">>;
  halt: HaltIfSent;
  print: (line: string) => void;
}): Promise<void> {
  try {
    await settleJobs(o);
  } catch (err) {
    // A failure here leaves a change unsettled: set the stop before the caller closes the DB.
    const line = o.halt.force(
      `the run could not settle its jobs (${redact(err instanceof Error ? err.message : err)})`,
    );
    if (line) o.print(line);
    throw err;
  } finally {
    // No check timer may fire once the caller closes the database.
    o.gate.dispose?.();
  }
}

async function settleJobs(o: Parameters<typeof settleRun>[0]): Promise<void> {
  await o.gate.settled();
  const pending = o.halt.mine().filter((j) => j.mode === "live" && j.rollbackState === "pending");
  if (pending.length === 0) return;
  await revertAndSettle(o);
  const why = `job ${pending.map((j) => j.id).join(", ")} still waited for Keep or Revert when the run ended`;
  // A revert the gate refused (turning IPv6 on needs the word) leaves its change
  // pending: halt() would hold the stop for it forever, so the stop is forced.
  const still = o.halt.mine().filter((j) => j.rollbackState === "pending");
  const line = still.length > 0 ? o.halt.force(why) : o.halt(why);
  if (line) o.print(line);
  if (still.length > 0) {
    o.print(
      `job ${still.map((j) => j.id).join(", ")} was not reverted; check the Deco in the app before clearing the stop.`,
    );
  }
}

// Ctrl-C / kill during a run: no new writes (gate.drain()), revert every pending change
// of this run and settle (revertAndSettle); then persist the stop, let go of the session
// and exit. Returns the function that removes the handlers (call it in `finally`).
export function onInterrupt(o: {
  db: Db;
  gate: Pick<Gate, "revertChanges" | "settled" | "drain">;
  halt: HaltIfSent;
  close: () => Promise<void>;
  print: (line: string) => void;
  signals?: {
    on(event: string, fn: () => void): unknown;
    off(event: string, fn: () => void): unknown;
  };
  exit?: (code: number) => void;
}): () => void {
  const signals = o.signals ?? process;
  const exit = o.exit ?? ((code: number) => process.exit(code));
  let running = false;
  const handler = (signal: string) => {
    if (running) return;
    running = true;
    o.gate.drain();
    void (async () => {
      o.print(
        `Interrupted (${signal}): reverting this run's pending changes, then stopping writes.`,
      );
      await revertAndSettle(o);
      // Nothing of this run moves any more (a refused revert stays pending): the stop
      // is persisted whatever flush would hold back.
      o.halt.force(`interrupted by ${signal}`);
      const last = o.halt.mine().at(-1);
      if (last && !policyRepo.stopped(o.db)) {
        policyRepo.stop(o.db, {
          reason: `live script stopped: interrupted by ${signal}`,
          jobId: last.id,
          at: Date.now(),
        });
      }
      const s = policyRepo.stopped(o.db);
      if (s) o.print(`Writes stopped in the panel (job ${s.jobId}).`);
      await o.close().catch(() => undefined);
      exit(130);
    })();
  };
  const onInt = () => handler("SIGINT");
  const onTerm = () => handler("SIGTERM");
  signals.on("SIGINT", onInt);
  signals.on("SIGTERM", onTerm);
  return () => {
    signals.off("SIGINT", onInt);
    signals.off("SIGTERM", onTerm);
  };
}

// A readline prompt swallows Ctrl-C (the input pauses instead), so the interrupt
// handler would never run while a script waits for an answer. Forward it.
export function forwardSigint(rl: { on(event: "SIGINT", fn: () => void): unknown }): void {
  rl.on("SIGINT", () => void process.emit("SIGINT" as never));
}
