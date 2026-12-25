// Before a live script sends anything: the live database must be quiet. A live script
// never resumes or boot-reverts another run's jobs, so a job still in flight or one
// waiting for Keep or Revert is the user's to resolve first (in the panel, or by
// checking the Deco in the Deco app). And only one writer at a time: a panel server
// answering on its port shares this database and its own gate.

import { connect } from "node:net";
import { claimDb, dbFileFor, type Db } from "../../../src/server/db/client.ts";
import type { Env } from "../../../src/server/env.ts";
import { limits } from "../../../src/server/limits.ts";
import { IN_FLIGHT, writeJobsRepo } from "../../../src/server/repos/writeJobsRepo.ts";

// Before openDb: held to the end of the run, so no panel can start on this database
// meanwhile either, nor `vp dev` in live mode (it would resume this run's jobs). Ends the script when one has it.
export function claimLiveDb(env: Pick<Env, "DATA_DIR">): void {
  if (claimDb(env.DATA_DIR, dbFileFor("live"))) return;
  console.error("a panel or another live script is using the live database: stop it first.");
  process.exit(1);
}

// The refusal text, or null when the run may start.
export async function liveDbRefusal(
  db: Db,
  panelRunning: () => Promise<boolean>,
): Promise<string | null> {
  const moving = writeJobsRepo.listByStates(db, IN_FLIGHT);
  if (moving.length > 0) {
    return `job ${moving.map((j) => j.id).join(", ")} is still in flight in the live database: let it finish in the panel, or check the Deco in the Deco app, before a live run.`;
  }
  const pending = writeJobsRepo.listRollbackPending(db);
  if (pending.length > 0) {
    return `job ${pending.map((j) => j.id).join(", ")} still waits for Keep or Revert: answer it in the panel (or check the Deco in the Deco app) before a live run.`;
  }
  if (await panelRunning()) {
    return "a panel server is running (its port answers): stop it before a live run, so one writer uses the database and the Deco.";
  }
  return null;
}

// One connect-only try to the panel's own port on this host (never the Deco).
export function panelServerProbe(env: Pick<Env, "HOST" | "PORT">): () => Promise<boolean> {
  return () =>
    new Promise((resolve) => {
      const host = env.HOST === "0.0.0.0" ? "127.0.0.1" : env.HOST;
      const socket = connect({ host, port: env.PORT });
      const done = (up: boolean) => {
        socket.destroy();
        resolve(up);
      };
      socket.setTimeout(limits.probeConnectTimeoutMs, () => done(false));
      socket.once("connect", () => done(true));
      socket.once("error", () => done(false));
    });
}
