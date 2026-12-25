// Panel control routes: status for the banner and header, the session
// controls, and clearing the writes-stopped stop. They reach the Deco only
// through the session and gate objects index.ts passes in; no router traffic of
// their own.

import type { Hono } from "hono";
import {
  acceptHostKeyRequestSchema,
  clearWritesStoppedRequestSchema,
  okSchema,
  statusSchema,
  unlockLoginRequestSchema,
} from "../shared/schemas/status.ts";
import { unlockGuard } from "./auth/loginGuard.ts";
import { parseBody } from "./auth/panelAuth.ts";
import { safeEqual } from "./auth/password.ts";
import type { Db } from "./db/client.ts";
import type { SessionStatus } from "./deco/session.ts";
import type { Env } from "./env.ts";
import type { WritesStopped } from "./gate/policy.ts";
import { limits } from "./limits.ts";
import { log } from "./log.ts";
import { auditRepo } from "./repos/auditRepo.ts";
import { loginLockRepo } from "./repos/loginLockRepo.ts";
import { IN_FLIGHT, writeJobsRepo } from "./repos/writeJobsRepo.ts";

// The slice of DecoSession the routes may use.
export type SessionControl = {
  status(): SessionStatus;
  releaseForApp(): Promise<void>;
  resume(): void;
  acceptHostKey(fingerprint: string): void;
};

// The slice of the gate the routes may use.
export type GateControl = {
  writesStopped(): WritesStopped | undefined;
  clearWritesStopped(): void;
  // Absent (test gates): no undo is ever running.
  undoing?(): boolean;
};

export type ControlDeps = {
  env: Env;
  db: Db;
  session: SessionControl;
  gate: GateControl;
  now: () => number;
};

// Panel actions that belong to no write job: opcode 0, no job.
const PANEL_OPCODE = 0;

export function mountControl(app: Hono, { env, db, session, gate, now }: ControlDeps): void {
  const ok = () => okSchema.parse({ ok: true });
  // Releasing or re-pinning mid-write would cut the verify step off.
  const writeInFlight = () =>
    writeJobsRepo.listByStates(db, IN_FLIGHT).some((j) => j.mode === env.DECO_MODE);

  // A LAN IP change being watched: the Deco's host key must not be re-pinned meanwhile.
  const lanIpWatched = () =>
    writeJobsRepo
      .listByStates(db, ["done"])
      .some(
        (j) => j.mode === env.DECO_MODE && j.name === "LAN_IP_SET" && j.rollbackState === "pending",
      );

  app.get("/api/status", (c) => {
    const inFlight = writeJobsRepo.listByStates(db, IN_FLIGHT);
    // A change waiting for Keep or Revert counts too, so a reloaded page still offers both.
    const active = [...inFlight, ...writeJobsRepo.listRollbackPending(db)];
    const stopped = gate.writesStopped();
    const stale = inFlight.filter((j) => j.mode !== env.DECO_MODE).map((j) => j.id);
    return c.json(
      statusSchema.parse({
        deco: session.status(),
        decoMode: env.DECO_MODE,
        writes: env.DECO_WRITES,
        writesStopped: stopped ?? null,
        activeJobId: active.find((j) => j.mode === env.DECO_MODE)?.id ?? null,
        staleJobs: { count: stale.length, ids: stale },
      }),
    );
  });

  // A released session refuses every login: an automatic revert due then would be lost.
  const revertOwed = () =>
    gate.undoing?.() === true ||
    writeJobsRepo.listRollbackPending(db).some((j) => j.mode === env.DECO_MODE);

  app.post("/api/session/release", async (c) => {
    if (revertOwed()) {
      return c.json(
        {
          error:
            "A change is waiting for Keep Changes or Revert, is being reverted or is still being checked. Keep or Revert it, or wait, then release",
        },
        409,
      );
    }
    if (writeInFlight()) return c.json({ error: "a write is in flight; wait for it" }, 409);
    await session.releaseForApp();
    return c.json(ok());
  });

  app.post("/api/session/resume", (c) => {
    if (session.status().state === "app_holds_session") {
      return c.json({ error: "the Deco app holds the session; wait for the back-off" }, 409);
    }
    session.resume();
    return c.json(ok());
  });

  app.post("/api/session/accept-host-key", async (c) => {
    const body = await parseBody(c, acceptHostKeyRequestSchema);
    if (!body) return c.json({ error: "invalid request" }, 400);
    if (writeInFlight()) return c.json({ error: "a write is in flight; wait for it" }, 409);
    if (lanIpWatched()) {
      return c.json(
        { error: "a LAN IP change is waiting for Keep Changes or Revert; decide that first" },
        409,
      );
    }
    try {
      session.acceptHostKey(body.fingerprint);
    } catch (err) {
      return c.json(
        { error: err instanceof Error ? err.message : "could not accept the host key" },
        400,
      );
    }
    return c.json(ok());
  });

  // The user re-entered the TP-Link ID password. Only compared with the one the
  // panel uses; this never logs in to the Deco.
  app.post("/api/session/unlock-login", async (c) => {
    const body = await parseBody(c, unlockLoginRequestSchema);
    if (!body) return c.json({ error: "invalid request" }, 400);
    const lock = loginLockRepo.get(db);
    if (!lock.locked) return c.json({ error: "the Deco login is not locked" }, 409);
    const t = now();
    const waitEnds = (lock.lockedAt ?? 0) + limits.loginUnlockMinWaitMs;
    if (waitEnds > t) {
      return c.json({ error: "wait before unlocking; see the runbook", retryAt: waitEnds }, 429);
    }
    const guarded = unlockGuard.lockedUntil(db, t);
    if (guarded !== undefined) {
      return c.json({ error: "too many wrong passwords, try later", retryAt: guarded }, 429);
    }
    unlockGuard.recordAttempt(db, t);
    if (!env.DECO_PASSWORD || !safeEqual(body.password, env.DECO_PASSWORD)) {
      return c.json(
        {
          error: "doesn't match the password the panel uses; fix DECO_PASSWORD in .env and restart",
        },
        400,
      );
    }
    unlockGuard.reset(db);
    loginLockRepo.clear(db);
    auditRepo.insert(db, {
      jobId: null,
      opcode: PANEL_OPCODE,
      before: { loginLocked: true, reason: lock.reason, lockedAt: lock.lockedAt },
      after: { loginLocked: false },
      result: `panel: cleared the Deco login lock (${lock.reason ?? "no reason recorded"})`,
      at: t,
    });
    log.info("cleared the Deco login lock");
    return c.json(ok());
  });

  app.post("/api/gate/clear-writes-stopped", async (c) => {
    const body = await parseBody(c, clearWritesStoppedRequestSchema);
    if (!body) return c.json({ error: "invalid request" }, 400);
    const stopped = gate.writesStopped();
    if (!stopped) return c.json({ error: "writes are not stopped" }, 409);
    // A stale screen must not clear a newer stop.
    if (stopped.jobId !== body.jobId) {
      return c.json({ error: "writes were stopped by a different job; reload" }, 409);
    }
    gate.clearWritesStopped();
    auditRepo.insert(db, {
      // The job row may have been swept; the audit FK must not fail the clear.
      jobId: writeJobsRepo.get(db, stopped.jobId) ? stopped.jobId : null,
      opcode: PANEL_OPCODE,
      before: { writesStopped: true, reason: stopped.reason },
      after: { writesStopped: false },
      result: `panel: cleared writes-stopped for job ${stopped.jobId}`,
      at: now(),
    });
    return c.json(ok());
  });
}
