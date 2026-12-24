import { afterAll, afterEach, beforeEach, describe, expect, it } from "vite-plus/test";
import { makeTempDb } from "../../db/testDb.ts";
import { limits } from "../../limits.ts";
import { overrideLimits } from "../../testing/limits.ts";
import { noIface, startSpeedServer, type SpeedServer } from "../../testing/speedServer.ts";
import { defaultRouteIface } from "./speedIface.ts";
import {
  createSpeedTest,
  measure,
  percentile,
  serverTimeMs,
  SpeedTestBusyError,
  SpeedTestTooSoonError,
} from "./speedtest.ts";

const t = makeTempDb();
let server: SpeedServer;
let restore: (() => void)[] = [];
const override = (change: Parameters<typeof overrideLimits>[0]) =>
  restore.push(overrideLimits(change));

beforeEach(async () => {
  server = await startSpeedServer();
  override({
    speedTestConnections: 4,
    speedTestRequestBytes: 500_000,
    speedTestDirectionMs: 600,
    speedTestWarmupMs: 250,
    speedTestMinWindowMs: 100,
    speedTestLatencySamples: 3,
    // Loopback moves gigabytes a second; the cap is tested on its own.
    speedTestMaxBytes: 1e12,
  });
});
afterEach(async () => {
  restore.toReversed().forEach((r) => r());
  restore = [];
  await server.close();
  t.db.$client.exec("DELETE FROM speed_tests;");
});
afterAll(() => t.cleanup());

const run = (iface = noIface) => measure({ base: server.base, iface });
const mbps = (bytesPerSecond: number) => (bytesPerSecond * 8) / 1e6;

describe("measure", () => {
  it("measures both directions over parallel connections and cleans up after itself", async () => {
    server.rate = () => 20_000_000;
    const o = await run(() => ({ speedMbps: null, txBytes: () => server.received }));
    expect(o.status).toBe("ok");
    expect(o.message).toBeNull();
    expect(server.peak).toEqual({ down: 4, up: 4 });
    expect(o.latencyMs).not.toBeNull();
    expect(o.downloadMbps).toBeGreaterThan(mbps(20_000_000) * 0.7);
    expect(o.downloadMbps).toBeLessThan(mbps(20_000_000) * 1.3);
    expect(o.uploadMbps).toBeGreaterThan(mbps(20_000_000) * 0.5);
    expect(o.uploadMbps).toBeLessThan(mbps(20_000_000) * 1.3);
    // In-flight requests were aborted and the agent destroyed: no socket is left.
    await expect.poll(() => server.sockets()).toBe(0);
  });

  it("leaves the warm-up out of the rate", async () => {
    const t0 = performance.now();
    // A burst far above the line rate, over before the warm-up ends.
    server.rate = () => (performance.now() - t0 < 150 ? 200_000_000 : 4_000_000);
    const o = await run();
    expect(o.downloadMbps).toBeLessThan(mbps(4_000_000) * 1.4);
  });

  it("counts partial requests on a 5 Mbps line", async () => {
    override({ speedTestRequestBytes: 25_000_000, speedTestDirectionMs: 1500 });
    server.rate = () => 625_000;
    const o = await run();
    expect(o.downloadMbps).toBeGreaterThan(3.5);
    expect(o.downloadMbps).toBeLessThan(6.5);
  });

  it("does not count upload bytes the interface never sent", async () => {
    // Paced well above the counter: unthrottled loopback starves the timers on a busy machine.
    override({ speedTestDirectionMs: 1500 });
    server.rate = () => 20_000_000;
    let tx = 0;
    // The counter moves 1 MB a second, whatever was handed to the sockets.
    const t0 = performance.now();
    const o = await run(() => ({
      speedMbps: null,
      txBytes: () => (tx = Math.round((performance.now() - t0) * 1000)),
    }));
    expect(tx).toBeGreaterThan(0);
    expect(o.uploadMbps).toBeGreaterThan(6);
    expect(o.uploadMbps).toBeLessThan(10);
  });

  it("enforces the byte cap while streaming", async () => {
    override({ speedTestMaxBytes: 3_000_000, speedTestWarmupMs: 50, speedTestMinWindowMs: 20 });
    server.rate = () => 10_000_000;
    const o = await run();
    expect(o.bytes).toBeLessThanOrEqual(3_000_000);
    expect(o.bytes).toBeGreaterThan(2_900_000);
    expect(o.status).toBe("partial");
    expect(o.message).toMatch(/data limit/);
    expect(o.downloadMbps).not.toBeNull();
    expect(o.uploadMbps).toBeNull();
  });

  it("a 429 before enough data gives no download value, sends no retry, and still uploads", async () => {
    server.rate = () => 20_000_000;
    server.limit = (path, bytes) => (path === "/__down" && bytes > 0 ? 3600 : null);
    const o = await run();
    expect(o.status).toBe("rate_limited");
    expect(o.message).toMatch(/slow down.*Download could not be measured/);
    expect(o.retryAfterMs).toBe(3_600_000);
    expect(o.downloadMbps).toBeNull();
    expect(o.uploadMbps).not.toBeNull();
    expect(server.requests.filter((r) => /bytes=[1-9]/.test(r.url))).toHaveLength(4);
  });

  it("a 429 on the latency request leaves the download endpoint alone", async () => {
    server.rate = () => 20_000_000;
    server.limit = (path) => (path === "/__down" ? 60 : null);
    const o = await run();
    expect(o.status).toBe("rate_limited");
    expect(server.requests.filter((r) => r.url.startsWith("/__down"))).toHaveLength(1);
    expect(o.uploadMbps).not.toBeNull();
  });

  it("keeps the value when the 429 comes after enough data", async () => {
    server.rate = () => 20_000_000;
    const t0 = performance.now();
    server.limit = (path, bytes) =>
      path === "/__down" && bytes > 0 && performance.now() - t0 > 450 ? 30 : null;
    const o = await run();
    expect(o.status).toBe("rate_limited");
    expect(o.downloadMbps).not.toBeNull();
    expect(o.retryAfterMs).toBe(30_000);
  });

  it("does not show a result above the link speed", async () => {
    server.rate = () => 20_000_000;
    const o = await run(() => ({ speedMbps: 10, txBytes: () => null }));
    expect(o.status).toBe("failed");
    expect(o.downloadMbps).toBeNull();
    expect(o.uploadMbps).toBeNull();
    expect(o.message).toMatch(/above this computer's 10 Mbps link/);
  });

  it("never calls __results and sends no cookie or identity", async () => {
    server.rate = () => 20_000_000;
    await run();
    for (const r of server.requests) {
      expect(r.url).toMatch(/^\/__(down|up)/);
      expect(r.headers["user-agent"]).toBe("speedtest/1.0");
      expect(r.headers.cookie).toBeUndefined();
      expect(r.headers.authorization).toBeUndefined();
    }
  });

  it("reports a failed run when the server cannot be reached", async () => {
    const base = server.base;
    await server.close();
    const o = await measure({ base, iface: noIface });
    expect(o.status).toBe("failed");
    expect(o.message).toBe("Cloudflare could not be reached");
  });
});

describe("helpers", () => {
  it("percentile interpolates and handles no samples", () => {
    expect(percentile([], 0.5)).toBeNull();
    expect(percentile([3, 1, 2], 0.5)).toBe(2);
    expect(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 0.9)).toBeCloseTo(9.1, 9);
  });
  it("reads the server time from server-timing", () => {
    expect(serverTimeMs("cfReqDur;dur=12.5")).toBe(12.5);
    expect(serverTimeMs("cfSpeedA;dur=1, cfSpeedB;dur=2.5")).toBe(3.5);
    expect(serverTimeMs(null)).toBe(0);
  });
  it("picks the lowest-metric default route", () => {
    const row = (name: string, dest: string, metric: number) =>
      `${name}\t${dest}\t0\t3\t0\t0\t${metric}\t00000000\t0\t0\t0`;
    const table = ["header", row("wlan0", "00000000", 600), row("eth0", "00000000", 100)];
    expect(defaultRouteIface(table.join("\n"))).toBe("eth0");
    expect(defaultRouteIface("header\n")).toBeNull();
  });
});

describe("createSpeedTest", () => {
  const make = (now?: () => number) =>
    createSpeedTest({ db: t.db, base: server.base, iface: noIface, now });

  it("stores a run with the new method and refuses a new one inside the gap", async () => {
    server.rate = () => 20_000_000;
    let wall = 1_000_000;
    const st = make(() => wall);
    const r = await st.run();
    expect(r.method).toBe(2);
    expect(st.list().results.map((x) => x.id)).toEqual([r.id]);
    const retryAt = r.finishedAt + limits.speedTestMinGapMs;
    expect(st.list().nextAllowedAt).toBe(retryAt);
    const sent = server.requests.length;
    await expect(st.run()).rejects.toMatchObject({ name: "SpeedTestTooSoonError", retryAt });
    expect(server.requests).toHaveLength(sent);
    wall += limits.speedTestMinGapMs + 1;
    expect((await st.run()).status).not.toBe("failed");
  });

  it("waits out retry-after, also after a restart", async () => {
    server.rate = () => 20_000_000;
    server.limit = (path, bytes) => (path === "/__down" && bytes > 0 ? 3600 : null);
    let wall = 1_000_000;
    const r = await make(() => wall).run();
    wall += limits.speedTestMinGapMs + 1;
    const restarted = make(() => wall);
    expect(restarted.list().nextAllowedAt).toBe(r.finishedAt + 3_600_000);
    await expect(restarted.run()).rejects.toBeInstanceOf(SpeedTestTooSoonError);
  });

  it("marks rows stored before the method column as the old method", () => {
    t.db.$client.exec(
      "INSERT INTO speed_tests (started_at, finished_at, status, bytes) VALUES (1, 2, 'ok', 3)",
    );
    expect(make().list().results[0]?.method).toBe(1);
  });

  it("runs one at a time", async () => {
    server.rate = () => 20_000_000;
    const st = make();
    const first = st.run();
    await expect(st.run()).rejects.toBeInstanceOf(SpeedTestBusyError);
    expect(st.list().running).toBe(true);
    await first;
    expect(st.list().running).toBe(false);
  });
});
