// Speed Test from the panel host to Cloudflare's public speed.cloudflare.com endpoints.
//
// The measurement method is ported from cloudflare/speedtest (https://github.com/cloudflare/speedtest),
// MIT License, Copyright (c) 2023 Cloudflare, Inc.: latency is the median time to the first byte of a
// zero-byte download, bandwidth is the 90th percentile of bytes / (request time - the server's own
// processing time from the `server-timing` header; downloads only, see request()), requests under 10 ms are ignored, a size step
// ends once requests last a second, and an HTTP 429 waits `retry-after`. Rewritten for Node's
// fetch; the library's browser timing, loaded latency and packet loss are not ported. The step plan is
// ours (docs/protocol/diagnostics.md 4): small, capped in bytes and time, user-triggered only.
//
// Never calls Cloudflare's results endpoint (`__results`), sends no cookie, account or token, and
// carries a generic User-Agent only.

import { Agent, fetch as undiciFetch } from "undici";
import type { LineLoad } from "../../gate/lineLoad.ts";
import type { Db } from "../../db/client.ts";
import { limits } from "../../limits.ts";
import { log } from "../../log.ts";
import { speedTestsRepo, type SpeedTestRow } from "../../repos/speedTestsRepo.ts";
import type { SpeedTestList, SpeedTestResult } from "../../../shared/schemas/diagnostics.ts";

const BASE = "https://speed.cloudflare.com";
const USER_AGENT = "speedtest/1.0";

// Request sizes and counts per direction. The last step runs only when every request of the one
// before it finished in under limits.speedTestFastRequestMs.
const LATENCY_PATH = "/__down?bytes=0";
const DOWNLOAD_STEPS = [
  { bytes: 100_000, count: 3 },
  { bytes: 1_000_000, count: 4 },
  { bytes: 10_000_000, count: 3 },
];
const DOWNLOAD_EXTRA = { bytes: 25_000_000, count: 2 };
const UPLOAD_STEPS = [
  { bytes: 100_000, count: 3 },
  { bytes: 1_000_000, count: 3 },
  { bytes: 10_000_000, count: 2 },
];
const UPLOAD_EXTRA = { bytes: 25_000_000, count: 1 };

export type SpeedFetch = (url: string, init: RequestInit) => Promise<Response>;

// Cloudflare is reached through our own Agent: never the process's default dispatcher, and no
// proxy from the environment.
let agent: Agent | undefined;
const directFetch: SpeedFetch = (url, init) => {
  agent ??= new Agent();
  return undiciFetch(url, { ...init, dispatcher: agent } as never) as unknown as Promise<Response>;
};

export type SpeedTestDeps = {
  db: Db;
  // Shared with the gate: set while a run is in progress.
  lineLoad?: LineLoad;
  // Why a run must not start now (a write job or a rollback window is open), or null.
  gateBusy?: () => string | null;
  fetch?: SpeedFetch;
  // Wall clock (stored instants) and a monotonic clock (durations): both injectable.
  now?: () => number;
  clock?: () => number;
  sleep?: (ms: number) => Promise<void>;
};

export class SpeedTestBusyError extends Error {
  override name = "SpeedTestBusyError";
  constructor() {
    super("a speed test is already running");
  }
}

export class SpeedTestTooSoonError extends Error {
  override name = "SpeedTestTooSoonError";
  readonly retryAt: number;
  constructor(retryAt: number) {
    super("a speed test finished a moment ago");
    this.retryAt = retryAt;
  }
}

// A change to the Deco is being applied or is waiting for Keep Changes / Revert.
export class SpeedTestBlockedError extends Error {
  override name = "SpeedTestBlockedError";
  constructor(why: string) {
    super(`not now: ${why}. A speed test would make its connectivity check unreliable`);
  }
}

export type SpeedTest = {
  run(): Promise<SpeedTestResult>;
  list(): SpeedTestList;
};

// Ends the run early; what was measured so far is kept.
class Stop extends Error {
  readonly status: "partial" | "rate_limited" | "failed";
  readonly reason: string;
  constructor(status: "partial" | "rate_limited" | "failed", reason: string) {
    super(reason);
    this.status = status;
    this.reason = reason;
  }
}

class RateLimited extends Error {
  readonly retryAfterMs: number;
  constructor(retryAfterMs: number) {
    super("rate limited");
    this.retryAfterMs = retryAfterMs;
  }
}

// The server's own processing time, which the library subtracts from the request time.
export function serverTimeMs(header: string | null): number {
  if (!header) return 0;
  const req = /cfReqDur;dur=([\d.]+)/.exec(header);
  if (req) return Number(req[1]);
  let sum = 0;
  for (const m of header.matchAll(/cfSpeed\w*;dur=([\d.]+)/g)) sum += Number(m[1]);
  return sum;
}

// Linear interpolation between the closest ranks; null for no samples.
export function percentile(values: readonly number[], p: number): number | null {
  if (values.length === 0) return null;
  const sorted = values.toSorted((a, b) => a - b);
  const idx = p * (sorted.length - 1);
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  return sorted[lo]! + (sorted[hi]! - sorted[lo]!) * (idx - lo);
}

function parseRetryAfter(header: string | null): number {
  const s = header === null ? NaN : Number(header);
  return Number.isFinite(s) && s >= 0 ? s * 1000 : limits.speedTestDefaultRetryAfterMs;
}

type Outcome = {
  status: "ok" | "partial" | "rate_limited" | "failed";
  message: string | null;
  latencyMs: number | null;
  jitterMs: number | null;
  downloadMbps: number | null;
  uploadMbps: number | null;
  bytes: number;
};

export async function measure(deps: {
  fetch: SpeedFetch;
  clock: () => number;
  sleep: (ms: number) => Promise<void>;
}): Promise<Outcome> {
  const { clock, sleep } = deps;
  const deadline = clock() + limits.speedTestRunTimeoutMs;
  let bytes = 0;
  let retried = false;

  // One timed request. Returns the time it took minus the server's own time, and the bytes moved.
  async function request(
    path: string,
    upload: number | null,
  ): Promise<{ ms: number; ttfb: number }> {
    for (;;) {
      if (clock() >= deadline) throw new Stop("partial", "Stopped at the time limit for a run");
      const moved = upload ?? Number(/bytes=(\d+)/.exec(path)?.[1] ?? 0);
      if (bytes + moved > limits.speedTestMaxBytes) {
        throw new Stop("partial", "Stopped at the data limit for a run");
      }
      const t0 = clock();
      let res: Response;
      let ttfb: number;
      try {
        res = await deps.fetch(`${BASE}${path}`, {
          method: upload === null ? "GET" : "POST",
          headers: {
            "user-agent": USER_AGENT,
            ...(upload === null ? {} : { "content-type": "text/plain" }),
          },
          body: upload === null ? undefined : new Uint8Array(upload),
          redirect: "manual",
          cache: "no-store",
          credentials: "omit",
          signal: AbortSignal.timeout(
            Math.max(1, Math.min(limits.speedTestRequestTimeoutMs, deadline - t0)),
          ),
        });
        ttfb = clock() - t0;
        if (res.status === 429) {
          void res.body?.cancel().catch(() => {});
          throw new RateLimited(parseRetryAfter(res.headers.get("retry-after")));
        }
        if (!res.ok) throw new Stop("failed", "Cloudflare answered with an error");
        const body = await res.arrayBuffer();
        bytes += upload ?? body.byteLength;
        // On `__up` Cloudflare's worker time covers receiving the body (measured 2026-12-22: 254 of
        // 280 ms for 10 MB), so subtracting it would leave almost no transfer time and report
        // several Gb/s. Only downloads and latency subtract the server's time.
        const server = upload === null ? serverTimeMs(res.headers.get("server-timing")) : 0;
        return {
          ms: Math.max(0, clock() - t0 - server),
          ttfb: Math.max(0, ttfb - server),
        };
      } catch (err) {
        if (err instanceof Stop) throw err;
        if (err instanceof RateLimited) {
          // Honour retry-after once per run, then stop.
          if (retried || err.retryAfterMs > limits.speedTestMaxRetryAfterMs) {
            throw new Stop("rate_limited", "Cloudflare asked us to slow down");
          }
          retried = true;
          await sleep(err.retryAfterMs);
          continue;
        }
        log.warn("speed test request failed", err instanceof Error ? err.name : "error");
        throw new Stop("partial", "A request failed or timed out");
      }
    }
  }

  const out: Outcome = {
    status: "ok",
    message: null,
    latencyMs: null,
    jitterMs: null,
    downloadMbps: null,
    uploadMbps: null,
    bytes: 0,
  };

  // Runs one direction's steps; the extra step only after a fast 10 MB step.
  async function direction(
    steps: readonly { bytes: number; count: number }[],
    extra: { bytes: number; count: number },
    upload: boolean,
  ): Promise<number | null> {
    const rates: number[] = [];
    const run = async (s: { bytes: number; count: number }) => {
      const times: number[] = [];
      for (let i = 0; i < s.count; i++) {
        const r = await request(
          upload ? "/__up" : `/__down?bytes=${s.bytes}`,
          upload ? s.bytes : null,
        );
        times.push(r.ms);
        if (r.ms >= limits.speedTestIgnoreUnderMs) rates.push((s.bytes * 8) / (r.ms / 1000));
      }
      return times;
    };
    let last: number[] = [];
    try {
      for (const s of steps) last = await run(s);
      if (last.every((t) => t < limits.speedTestFastRequestMs)) await run(extra);
    } catch (err) {
      // Keep what this direction measured, then end the run.
      const p = percentile(rates, limits.speedTestBandwidthPercentile);
      if (upload) out.uploadMbps = p === null ? null : p / 1e6;
      else out.downloadMbps = p === null ? null : p / 1e6;
      throw err;
    }
    const p = percentile(rates, limits.speedTestBandwidthPercentile);
    return p === null ? null : p / 1e6;
  }

  const samples: number[] = [];
  const setLatency = () => {
    out.latencyMs = percentile(samples, limits.speedTestLatencyPercentile);
    out.jitterMs =
      samples.length > 1
        ? samples.slice(1).reduce((a, s, i) => a + Math.abs(s - samples[i]!), 0) /
          (samples.length - 1)
        : null;
  };
  try {
    for (let i = 0; i < limits.speedTestLatencySamples; i++) {
      samples.push((await request(LATENCY_PATH, null)).ttfb);
    }
    setLatency();
    out.downloadMbps = await direction(DOWNLOAD_STEPS, DOWNLOAD_EXTRA, false);
    out.uploadMbps = await direction(UPLOAD_STEPS, UPLOAD_EXTRA, true);
  } catch (err) {
    if (!(err instanceof Stop)) throw err;
    // Samples taken before the stop still count.
    if (out.latencyMs === null && samples.length > 0) setLatency();
    const measured = out.latencyMs !== null || out.downloadMbps !== null || out.uploadMbps !== null;
    out.status = err.status === "partial" && !measured ? "failed" : err.status;
    out.message =
      out.status === "failed" && err.status === "partial"
        ? "Cloudflare could not be reached"
        : err.reason;
  }
  out.bytes = bytes;
  return out;
}

const toResult = (r: SpeedTestRow): SpeedTestResult => ({
  id: r.id,
  startedAt: r.startedAt,
  finishedAt: r.finishedAt,
  status: r.status as SpeedTestResult["status"],
  message: r.message,
  latencyMs: r.latencyMs,
  jitterMs: r.jitterMs,
  downloadMbps: r.downloadMbps,
  uploadMbps: r.uploadMbps,
  bytes: r.bytes,
});

export function createSpeedTest(deps: SpeedTestDeps): SpeedTest {
  const { db } = deps;
  const now = deps.now ?? Date.now;
  const clock = deps.clock ?? (() => performance.now());
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const doFetch: SpeedFetch = deps.fetch ?? directFetch;
  let running = false;

  const nextAllowedAt = (): number | null => {
    const last = speedTestsRepo.latest(db);
    if (!last) return null;
    const at = last.finishedAt + limits.speedTestMinGapMs;
    return at > now() ? at : null;
  };

  return {
    async run() {
      if (running) throw new SpeedTestBusyError();
      const wait = nextAllowedAt();
      if (wait !== null) throw new SpeedTestTooSoonError(wait);
      // Checked and marked in the same tick, so the gate cannot start a watched write between.
      const why = deps.gateBusy?.() ?? null;
      if (why !== null) throw new SpeedTestBlockedError(why);
      running = true;
      const endLoad = deps.lineLoad?.begin();
      const startedAt = now();
      try {
        const o = await measure({ fetch: doFetch, clock, sleep });
        return toResult(speedTestsRepo.insert(db, { ...o, startedAt, finishedAt: now() }));
      } finally {
        endLoad?.();
        running = false;
      }
    },
    list() {
      return {
        provider: "cloudflare",
        results: speedTestsRepo.recent(db, limits.speedTestListMax).map(toResult),
        running,
        nextAllowedAt: nextAllowedAt(),
      };
    },
  };
}
