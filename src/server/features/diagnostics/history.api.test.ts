import { afterAll, beforeEach, describe, expect, it } from "vite-plus/test";
import { historyResultSchema } from "../../../shared/schemas/diagnostics.ts";
import { createApp } from "../../app.ts";
import { makeTempDb } from "../../db/testDb.ts";
import { diagSamplesRepo } from "../../repos/diagSamplesRepo.ts";
import { sample } from "../../repos/diagSamplesFixture.ts";
import { authed, login, panelEnv, stubGate, stubSession } from "../../testing/panel.ts";
import { createDiagnostics } from "./diagnostics.ts";
import { createReads } from "../reads.ts";
import type { RouterPort } from "../../deco/port.ts";

const t = makeTempDb();
afterAll(() => t.cleanup());
beforeEach(() => {
  t.db.$client.exec("DELETE FROM sessions; DELETE FROM diag_samples;");
});

const NOW = 1_000_000_000_000;
const MIN = 60_000;

async function mk() {
  const port: RouterPort = {
    read: async () => ({}),
    write: async () => {
      throw new Error("history never writes");
    },
  };
  const session = stubSession();
  const diagnostics = createDiagnostics({
    reads: createReads({ port, session, now: () => NOW }),
    probe: {
      ping: async () => "unavailable",
      resolve: async () => true,
      pingStats: async () => ({ status: "unavailable" }),
      tracepath: async () => ({ status: "unavailable" }),
      lookup: async () => ({ status: "unavailable" }),
      icmpMode: async () => "unavailable",
    },
    hostNets: () => [],
    targets: { publicV4: [], publicV6: [], dnsName: "example.com" },
    now: () => NOW,
  });
  const app = createApp(await panelEnv(), {
    db: t.db,
    port,
    session,
    gate: stubGate(t.db),
    diagnostics,
    now: () => NOW,
  });
  return { app, api: authed(app, await login(app)) };
}

describe("GET /api/diagnostics/history", () => {
  it("needs a panel session", async () => {
    const { app } = await mk();
    expect((await app.request("/api/diagnostics/history")).status).toBe(401);
  });

  it("returns points, outages, gaps and a summary for the range", async () => {
    for (let i = 0; i < 10; i++) {
      const down = i === 4 || i === 5;
      diagSamplesRepo.insert(
        t.db,
        sample(NOW - (60 - i) * MIN, {
          inetStatus: "online",
          decoLoss: 0,
          decoMs: 1,
          v4Loss: down ? 100 : 0,
          v4Ms: down ? null : 10,
          gatewayLoss: down ? 100 : 0,
        }),
      );
    }
    // After a long pause (the panel was off): a gap, not an outage.
    diagSamplesRepo.insert(t.db, sample(NOW - MIN, { v4Loss: 0, v4Ms: 10 }));
    const { api } = await mk();
    const res = await api(`/api/diagnostics/history?from=${NOW - 120 * MIN}&to=${NOW}`);
    expect(res.status).toBe(200);
    const r = historyResultSchema.parse(await res.json());
    expect(r.outages).toHaveLength(1);
    expect(r.outages[0]).toMatchObject({
      start: NOW - 56 * MIN,
      end: NOW - 54 * MIN,
      layer: "isp_gateway",
      source: "internet_unreachable",
    });
    expect(r.gaps).toHaveLength(1);
    expect(r.summary).toMatchObject({ samples: 11, outageCount: 1 });
    expect(r.summary.uptimePct).toBeCloseTo(81.8, 1);
    expect(r.points.length).toBeLessThanOrEqual(500);
  });

  it("downsamples a long range to at most 500 points", async () => {
    for (let i = 0; i < 2_000; i++)
      diagSamplesRepo.insert(
        t.db,
        sample(NOW - 29 * 24 * 60 * MIN + i * MIN, { v4Ms: 9, v4Loss: 0 }),
      );
    const { api } = await mk();
    const r = historyResultSchema.parse(
      await (
        await api(`/api/diagnostics/history?from=${NOW - 30 * 24 * 60 * MIN}&to=${NOW}`)
      ).json(),
    );
    expect(r.points.length).toBeLessThanOrEqual(500);
    expect(r.points.length).toBeGreaterThan(10);
  });

  it("defaults to the last day and refuses a bad range", async () => {
    diagSamplesRepo.insert(t.db, sample(NOW - 2 * 24 * 60 * MIN));
    diagSamplesRepo.insert(t.db, sample(NOW - MIN));
    const { api } = await mk();
    const r = historyResultSchema.parse(await (await api("/api/diagnostics/history")).json());
    expect(r.summary.samples).toBe(1);
    expect((await api(`/api/diagnostics/history?from=${NOW}&to=${NOW - 1}`)).status).toBe(400);
    expect((await api("/api/diagnostics/history?from=abc")).status).toBe(400);
    expect((await api(`/api/diagnostics/history?from=0&to=${NOW}`)).status).toBe(400);
  });
});
