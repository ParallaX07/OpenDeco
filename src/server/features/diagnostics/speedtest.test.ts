import { afterAll, afterEach, describe, expect, it } from "vite-plus/test";
import { makeTempDb } from "../../db/testDb.ts";
import { limits } from "../../limits.ts";
import {
  createSpeedTest,
  measure,
  percentile,
  serverTimeMs,
  SpeedTestBusyError,
  SpeedTestTooSoonError,
  type SpeedFetch,
} from "./speedtest.ts";

const t = makeTempDb();
afterAll(() => t.cleanup());
afterEach(() => t.db.$client.exec("DELETE FROM speed_tests;"));

// A fake Cloudflare on a fake clock: a request costs 5 ms of server time (reported in
// server-timing) plus its bytes at `bytesPerMs`, so the expected rates are exact. Latency
// requests (0 bytes) cost 5 ms plus `latency[i]`.
function fake(opts: {
  bytesPerMs: number;
  latency?: number[];
  throttle?: (n: number) => number | null;
}) {
  const clock = { t: 0 };
  const calls: { url: string; method: string; headers: Record<string, string> }[] = [];
  const sleeps: number[] = [];
  let latencyIdx = 0;
  const fetch: SpeedFetch = async (url, init) => {
    calls.push({
      url,
      method: init.method ?? "GET",
      headers: init.headers as Record<string, string>,
    });
    const n = calls.length;
    const retry = opts.throttle?.(n);
    if (retry !== undefined && retry !== null) {
      return new Response("slow down", { status: 429, headers: { "retry-after": String(retry) } });
    }
    const down = /__down\?bytes=(\d+)/.exec(url);
    const bytes = down ? Number(down[1]) : (init.body as Uint8Array).byteLength;
    const extra = bytes === 0 ? (opts.latency?.[latencyIdx++] ?? 0) : bytes / opts.bytesPerMs;
    clock.t += 5 + extra;
    // Like the real `__up`, an upload's worker time covers receiving the body.
    const timing = down ? "cfReqDur;dur=5" : `cfSpeedEdge;dur=1, cfSpeedWorker;dur=${4 + extra}`;
    return new Response(down ? new Uint8Array(bytes) : "ok", {
      headers: { "server-timing": timing },
    });
  };
  return {
    fetch,
    calls,
    sleeps,
    clock: () => clock.t,
    sleep: async (ms: number) => {
      sleeps.push(ms);
      clock.t += ms;
    },
  };
}

describe("measure", () => {
  it("computes latency (median), jitter and the 90th percentile bandwidth", async () => {
    const f = fake({ bytesPerMs: 10_000, latency: [10, 11, 12, 13, 14, 15, 16, 17, 18, 19] });
    const o = await measure(f);
    expect(o.status).toBe("ok");
    expect(o.latencyMs).toBeCloseTo(14.5, 6);
    expect(o.jitterMs).toBeCloseTo(1, 6);
    // 10 000 bytes/ms = 80 Mb/s, every request the same.
    expect(o.downloadMbps).toBeCloseTo(80, 6);
    // Uploads keep the server's 5 ms in the time (its worker time includes the body): 10 MB in
    // 1005 ms. Subtracting server-timing here would report an impossible rate.
    expect(o.uploadMbps).toBeCloseTo(80_000 / 1005, 6);
    // 10 MB took 1 s, not under it: the 25 MB steps did not run.
    expect(f.calls.some((c) => c.url.endsWith("bytes=25000000"))).toBe(false);
    expect(o.bytes).toBe(300_000 + 4_000_000 + 30_000_000 + 300_000 + 3_000_000 + 20_000_000);
  });

  it("runs the 25 MB steps only on a fast line", async () => {
    const f = fake({ bytesPerMs: 100_000 });
    const o = await measure(f);
    expect(f.calls.filter((c) => c.url.endsWith("bytes=25000000"))).toHaveLength(2);
    expect(f.calls.filter((c) => c.method === "POST")).toHaveLength(3 + 3 + 2 + 1);
    expect(o.downloadMbps).toBeCloseTo(800, 6);
  });

  it("never calls __results, sends no cookie or identity, only the speed.cloudflare.com host", async () => {
    const f = fake({ bytesPerMs: 100_000 });
    await measure(f);
    for (const c of f.calls) {
      expect(c.url.startsWith("https://speed.cloudflare.com/__")).toBe(true);
      expect(c.url).not.toContain("__results");
      expect(Object.keys(c.headers).sort()).toEqual(
        c.method === "POST" ? ["content-type", "user-agent"] : ["user-agent"],
      );
      expect(c.headers["user-agent"]).toBe("speedtest/1.0");
    }
  });

  it("stops at the byte cap and keeps what it measured", async () => {
    const saved = limits.speedTestMaxBytes;
    (limits as { speedTestMaxBytes: number }).speedTestMaxBytes = 5_000_000;
    try {
      const f = fake({ bytesPerMs: 10_000 });
      const o = await measure(f);
      expect(o.status).toBe("partial");
      expect(o.message).toMatch(/data limit/);
      expect(o.bytes).toBeLessThanOrEqual(5_000_000);
      expect(o.latencyMs).not.toBeNull();
      expect(o.downloadMbps).toBeCloseTo(80, 6);
      expect(o.uploadMbps).toBeNull();
    } finally {
      (limits as { speedTestMaxBytes: number }).speedTestMaxBytes = saved;
    }
  });

  it("stops at the time cap", async () => {
    const saved = limits.speedTestRunTimeoutMs;
    (limits as { speedTestRunTimeoutMs: number }).speedTestRunTimeoutMs = 2000;
    try {
      const o = await measure(fake({ bytesPerMs: 1000 }));
      expect(o.status).toBe("partial");
      expect(o.message).toMatch(/time limit/);
    } finally {
      (limits as { speedTestRunTimeoutMs: number }).speedTestRunTimeoutMs = saved;
    }
  });

  it("honours retry-after once, then stops with rate_limited", async () => {
    // The 3rd request gets a 429 (wait 2 s, retry works); the 6th gets another: stop.
    const f = fake({
      bytesPerMs: 10_000,
      throttle: (n) => (n === 3 ? 2 : n === 7 ? 1 : null),
    });
    const o = await measure(f);
    expect(f.sleeps).toEqual([2000]);
    expect(o.status).toBe("rate_limited");
    expect(o.message).toBe("Cloudflare asked us to slow down");
    expect(o.latencyMs).not.toBeNull();
  });

  it("does not wait for a retry-after longer than the maximum", async () => {
    const f = fake({ bytesPerMs: 10_000, throttle: (n) => (n === 1 ? 3600 : null) });
    const o = await measure(f);
    expect(f.sleeps).toEqual([]);
    expect(o.status).toBe("rate_limited");
    expect(f.calls).toHaveLength(1);
  });

  it("reports a failed run when Cloudflare cannot be reached", async () => {
    const o = await measure({
      fetch: async () => {
        throw new Error("ECONNREFUSED");
      },
      clock: () => 0,
      sleep: async () => {},
    });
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
});

describe("createSpeedTest", () => {
  it("stores a run, lists it, and refuses a new one inside the gap with retryAt", async () => {
    let wall = 1_000_000;
    const f = fake({ bytesPerMs: 10_000 });
    const st = createSpeedTest({
      db: t.db,
      fetch: f.fetch,
      clock: f.clock,
      sleep: f.sleep,
      now: () => wall,
    });
    const r = await st.run();
    expect(r.status).toBe("ok");
    expect(st.list().results.map((x) => x.id)).toEqual([r.id]);
    expect(st.list().nextAllowedAt).toBe(r.finishedAt + limits.speedTestMinGapMs);

    const calls = f.calls.length;
    await expect(st.run()).rejects.toMatchObject({
      name: "SpeedTestTooSoonError",
      retryAt: r.finishedAt + limits.speedTestMinGapMs,
    });
    expect(f.calls).toHaveLength(calls); // nothing was sent
    expect(SpeedTestTooSoonError).toBeDefined();

    wall += limits.speedTestMinGapMs + 1;
    expect((await st.run()).status).toBe("ok");
  });

  it("runs one at a time", async () => {
    let release: () => void = () => {};
    const hold = new Promise<void>((r) => (release = r));
    const f = fake({ bytesPerMs: 10_000 });
    const st = createSpeedTest({
      db: t.db,
      clock: f.clock,
      sleep: f.sleep,
      fetch: async (u, i) => {
        await hold;
        return f.fetch(u, i);
      },
    });
    const first = st.run();
    await expect(st.run()).rejects.toBeInstanceOf(SpeedTestBusyError);
    expect(st.list().running).toBe(true);
    release();
    await first;
    expect(st.list().running).toBe(false);
  });
});
