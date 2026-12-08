// Builds the app's RouterPort for the configured mode. `DECO_MODE=fake` (the
// default, and what `vp dev` uses) starts the fake Deco in this process and
// points a real DecoSession at it over real SSH, so the whole stack runs
// without a router. `DECO_MODE=live` builds the session from DECO_HOST,
// DECO_EMAIL and DECO_PASSWORD; it connects only on the first request.

import type { Db } from "../db/client.ts";
import type { Env } from "../env.ts";
import { log, redact } from "../log.ts";
import { settingsRepo } from "../repos/settingsRepo.ts";
import { createLivePort, type RouterPort } from "./port.ts";
import { DecoSession, sessionConfigFromEnv } from "./session.ts";
import { discover } from "./tdp.ts";

// The fake's host keys change on every start, so fake mode pins its own key
// and forgets it at startup; the real Deco's pin is never touched.
const FAKE_HOST_KEY_SETTING = "deco.fake.hostKey";

export type Router = {
  port: RouterPort;
  session: DecoSession;
  // Releases the Deco session (and stops the fake).
  close(): Promise<void>;
};

export async function createRouter(env: Env, db: Db): Promise<Router> {
  if (env.DECO_MODE === "live") {
    const session = new DecoSession({ db, config: sessionConfigFromEnv(env) });
    return { port: createLivePort(session), session, close: () => session.close() };
  }

  let fake: Awaited<ReturnType<(typeof import("./fake/index.ts"))["startFakeDeco"]>>;
  try {
    const { startFakeDeco } = await import("./fake/index.ts");
    fake = await startFakeDeco();
  } catch (err) {
    // Never keep /api/health from coming up: serve a port whose reads all fail.
    log.error(`the fake Deco could not start: ${redact(err)}`);
    const session = new DecoSession({ db, config: {} });
    return { port: createLivePort(session), session, close: () => session.close() };
  }
  settingsRepo.remove(db, FAKE_HOST_KEY_SETTING);
  const session = new DecoSession({
    db,
    config: { host: fake.host, email: fake.email, password: fake.password },
    discover: (host) => discover(host, { port: fake.tdpPort }),
    hostKeySetting: FAKE_HOST_KEY_SETTING,
  });
  log.info(`fake Deco on ${fake.host}:${fake.sshPort} (tdp udp ${fake.tdpPort})`);
  return {
    port: createLivePort(session),
    session,
    close: async () => {
      await session.close();
      await fake.stop();
    },
  };
}
