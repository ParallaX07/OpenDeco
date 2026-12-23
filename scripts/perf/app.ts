// The panel in this process (fake Deco, temp database), for scripts that look inside it.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../../src/server/app.ts";
import { closeDb, openDb } from "../../src/server/db/client.ts";
import { authed, login, panelEnv } from "../../src/server/testing/panel.ts";
import { createWiring } from "../../src/server/wiring.ts";
import { ROOT } from "./lib.ts";

export async function inProcessPanel() {
  const dir = mkdtempSync(join(tmpdir(), "deco-perf-"));
  const env = await panelEnv({ DECO_MODE: "fake" });
  const db = openDb(dir, join(ROOT, "drizzle"));
  const wiring = await createWiring(env, db);
  const app = createApp(env, { ...wiring, db });
  const get = authed(app, await login(app));
  return {
    app,
    db,
    wiring,
    get,
    async stop() {
      await wiring.close();
      closeDb(db);
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

// Every GET /api route the app mounts, with :mac and :id filled in.
export async function getRoutes(panel: Awaited<ReturnType<typeof inProcessPanel>>) {
  const { clients } = (await (await panel.get("/api/clients")).json()) as {
    clients: { mac: string; online: boolean }[];
  };
  const mac = encodeURIComponent((clients.find((c) => c.online) ?? clients[0])!.mac);
  const paths = panel.app.routes
    .filter((r) => r.method === "GET" && r.path.startsWith("/api/") && !r.path.includes("*"))
    .map((r) => r.path.replace(":mac", mac).replace(":id", "1"));
  return [...new Set(paths)].toSorted();
}
