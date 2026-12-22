import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vite-plus/test";
import { speedTestListSchema, speedTestResultSchema } from "../../../shared/schemas/diagnostics.ts";
import { createApp } from "../../app.ts";
import { makeTempDb } from "../../db/testDb.ts";
import type { RouterPort } from "../../deco/port.ts";
import { limits } from "../../limits.ts";
import { authed, csrf, login, panelEnv, stubGate, stubSession } from "../../testing/panel.ts";
import { overrideLimits } from "../../testing/limits.ts";
import { noIface, startSpeedServer, type SpeedServer } from "../../testing/speedServer.ts";
import { createSpeedTest } from "./speedtest.ts";

const t = makeTempDb();
afterAll(() => t.cleanup());
beforeEach(() => {
  t.db.$client.exec("DELETE FROM sessions; DELETE FROM speed_tests;");
});

const port: RouterPort = {
  read: async () => ({}),
  write: async () => {
    throw new Error("never writes");
  },
};

let server: SpeedServer;
let restore: () => void;
beforeAll(async () => {
  server = await startSpeedServer();
  server.rate = () => 20_000_000;
  restore = overrideLimits({
    speedTestDirectionMs: 200,
    speedTestWarmupMs: 50,
    speedTestMinWindowMs: 20,
    speedTestLatencySamples: 2,
  });
});
afterAll(async () => {
  restore();
  await server.close();
});

async function mk(opts: { speed?: boolean } = {}) {
  server.requests.length = 0;
  const session = stubSession();
  const speedtest =
    opts.speed === false
      ? undefined
      : createSpeedTest({ db: t.db, base: server.base, iface: noIface });
  const app = createApp(await panelEnv(), {
    db: t.db,
    port,
    session,
    gate: stubGate(t.db),
    speedtest,
  });
  return { app, api: authed(app, await login(app)) };
}

describe("/api/diagnostics/speedtest", () => {
  it("needs a panel session", async () => {
    const { app } = await mk();
    expect((await app.request("/api/diagnostics/speedtest")).status).toBe(401);
    expect(
      (await app.request("/api/diagnostics/speedtest", { method: "POST", headers: csrf })).status,
    ).toBe(401);
    expect(server.requests).toHaveLength(0);
  });

  it("is not mounted (404) when the provider is off", async () => {
    const { api } = await mk({ speed: false });
    expect((await api("/api/diagnostics/speedtest")).status).toBe(404);
    expect((await api("/api/diagnostics/speedtest", { method: "POST" })).status).toBe(404);
  });

  it("runs, stores and lists a run, and answers 429 with retryAt inside the gap", async () => {
    const { api } = await mk();
    expect(
      speedTestListSchema.parse(await (await api("/api/diagnostics/speedtest")).json()),
    ).toMatchObject({
      results: [],
      running: false,
      nextAllowedAt: null,
    });
    const run = await api("/api/diagnostics/speedtest", { method: "POST" });
    expect(run.status).toBe(200);
    const r = speedTestResultSchema.parse(await run.json());
    expect(r.status).not.toBe("failed");
    expect(server.requests.some((r) => r.url.includes("__results"))).toBe(false);

    const list = speedTestListSchema.parse(await (await api("/api/diagnostics/speedtest")).json());
    expect(list.results.map((x) => x.id)).toEqual([r.id]);

    const sent = server.requests.length;
    const again = await api("/api/diagnostics/speedtest", { method: "POST" });
    expect(again.status).toBe(429);
    expect(await again.json()).toMatchObject({ retryAt: r.finishedAt + limits.speedTestMinGapMs });
    expect(server.requests).toHaveLength(sent);
  });
});
