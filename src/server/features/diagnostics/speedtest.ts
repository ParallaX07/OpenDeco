// Speed Test from the panel host to Cloudflare's public speed.cloudflare.com endpoints: latency and
// jitter on an idle line, then download, then upload, each over parallel HTTP/1.1 connections for a
// fixed time, counting bytes as they stream (docs/protocol/diagnostics.md 4).
//
// The endpoints (`__down`, `__up`) and the latency method (median time to the first byte of a
// zero-byte download, less the `server-timing` server time) are ported from cloudflare/speedtest
// (https://github.com/cloudflare/speedtest), MIT License, Copyright (c) 2023 Cloudflare, Inc. The
// bandwidth method is ours. User-triggered only, capped in bytes and time.
//
// Never calls Cloudflare's results endpoint (`__results`), sends no cookie, account or token, uses
// no proxy, and carries a generic User-Agent only.

import type { Readable } from "node:stream";
import { Agent, request } from "undici";
import type { LineLoad } from "../../gate/lineLoad.ts";
import type { Db } from "../../db/client.ts";
import { limits } from "../../limits.ts";
import { log } from "../../log.ts";
import { speedTestsRepo, type SpeedTestRow } from "../../repos/speedTestsRepo.ts";
import type { SpeedTestList, SpeedTestResult } from "../../../shared/schemas/diagnostics.ts";
import { outgoingIface, type Iface } from "./speedIface.ts";

const BASE = "https://speed.cloudflare.com";
const USER_AGENT = "speedtest/1.0";
// How rows are stored now; 1 is the old single-connection method.
const METHOD = 2;
// The one upload chunk, reused for every request.
const ZERO = Buffer.alloc(64 * 1024);

export type SpeedTestDeps = {
  db: Db;
  // Shared with the gate: set while a run is in progress.
  lineLoad?: LineLoad;
  // Why a run must not start now (a write job or a rollback window is open), or null.
  gateBusy?: () => string | null;
  // Tests point this at a local server.
  base?: string;
  // The interface the test leaves through (link speed, sent-bytes counter).
  iface?: () => Iface;
  // Wall clock for stored instants.
  now?: () => number;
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
    super("it is too soon for another speed test");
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

// The server's own processing time, subtracted from the latency samples.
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

function retryAfterMs(header: unknown): number {
  const s = typeof header === "string" ? Number(header) : NaN;
  const ms = Number.isFinite(s) && s >= 0 ? s * 1000 : limits.speedTestDefaultRetryAfterMs;
  return Math.min(ms, limits.speedTestMaxRetryAfterMs);
}

type Run = {
  agent: Agent;
  base: string;
  iface: Iface;
  // Moved in both directions so far.
  bytes: number;
};

type Transfer = {
  mbps: number | null;
  // Set when Cloudflare answered 429.
  retryAfterMs: number | null;
  capped: boolean;
  failed: boolean;
};

// One direction: every connection loops requests until the time is up, and the rate is the bytes
// counted after the warm-up over the time after the warm-up, so a stall lowers it.
async function transfer(run: Run, upload: boolean, ms: number): Promise<Transfer> {
  const ac = new AbortController();
  const out: Transfer = { mbps: null, retryAfterMs: null, capped: false, failed: false };
  let moved = 0;
  const sample = () => ({
    t: performance.now(),
    moved,
    tx: upload ? run.iface.txBytes() : null,
  });
  let warm: ReturnType<typeof sample> | undefined;
  let end: ReturnType<typeof sample> | undefined;
  ac.signal.addEventListener("abort", () => (end = sample()));
  const warmTimer = setTimeout(() => (warm = sample()), limits.speedTestWarmupMs);
  const stopTimer = setTimeout(() => ac.abort(), ms);

  // Books n bytes against the run's cap, or ends the direction.
  const book = (n: number) => {
    if (ac.signal.aborted) return false;
    if (run.bytes + n > limits.speedTestMaxBytes) {
      out.capped = true;
      ac.abort();
      return false;
    }
    run.bytes += n;
    return true;
  };

  // A chunk counts once the socket has taken it: the generator only resumes then.
  async function* uploadBody() {
    for (let left = limits.speedTestRequestBytes; left > 0;) {
      const n = Math.min(left, ZERO.length);
      if (!book(n)) throw new Error("stopped");
      yield ZERO.subarray(0, n);
      left -= n;
      if (!ac.signal.aborted) moved += n;
    }
  }

  async function connection() {
    while (!ac.signal.aborted) {
      try {
        const res = await request(
          upload ? `${run.base}/__up` : `${run.base}/__down?bytes=${limits.speedTestRequestBytes}`,
          {
            method: upload ? "POST" : "GET",
            headers: {
              "user-agent": USER_AGENT,
              ...(upload
                ? {
                    "content-type": "application/octet-stream",
                    "content-length": String(limits.speedTestRequestBytes),
                  }
                : {}),
            },
            // undici takes an async iterable and waits for the socket to drain between chunks; its
            // types do not say so.
            body: upload ? (uploadBody() as unknown as Readable) : undefined,
            dispatcher: run.agent,
            signal: ac.signal,
          },
        );
        if (res.statusCode !== 200) {
          await res.body.dump();
          if (res.statusCode === 429) {
            // No retry: the whole direction stops.
            out.retryAfterMs = retryAfterMs(res.headers["retry-after"]);
            ac.abort();
          } else out.failed = true;
          return;
        }
        if (upload) await res.body.dump();
        else {
          let got = 0;
          for await (const chunk of res.body as AsyncIterable<Buffer>) {
            if (!book(chunk.length)) break;
            moved += chunk.length;
            got += chunk.length;
          }
          // An empty answer must not turn into a request loop.
          if (got === 0 && !ac.signal.aborted) {
            out.failed = true;
            return;
          }
        }
      } catch (err) {
        if (ac.signal.aborted) return;
        log.warn("speed test request failed", err instanceof Error ? err.name : "error");
        out.failed = true;
        return;
      }
    }
  }

  try {
    await Promise.all(Array.from({ length: limits.speedTestConnections }, connection));
  } finally {
    clearTimeout(warmTimer);
    clearTimeout(stopTimer);
    end ??= sample();
    ac.abort();
  }

  if (warm && end.t - warm.t >= limits.speedTestMinWindowMs) {
    let bytes = end.moved - warm.moved;
    // Bytes still queued in this computer's send buffers have not been sent: the interface's own
    // counter bounds the upload (it also counts headers and other traffic, so it is never lower
    // than what really went out).
    if (warm.tx !== null && end.tx !== null) bytes = Math.min(bytes, end.tx - warm.tx);
    if (bytes > 0) out.mbps = (bytes * 8) / ((end.t - warm.t) * 1000);
  }
  return out;
}

type Outcome = {
  status: "ok" | "partial" | "rate_limited" | "failed";
  message: string | null;
  latencyMs: number | null;
  jitterMs: number | null;
  downloadMbps: number | null;
  uploadMbps: number | null;
  bytes: number;
  retryAfterMs: number | null;
};

export async function measure(deps: { base?: string; iface?: () => Iface } = {}): Promise<Outcome> {
  const deadline = performance.now() + limits.speedTestRunTimeoutMs;
  const run: Run = {
    agent: new Agent({ connections: limits.speedTestConnections, pipelining: 1, allowH2: false }),
    base: deps.base ?? BASE,
    iface: (deps.iface ?? outgoingIface)(),
    bytes: 0,
  };
  const out: Outcome = {
    status: "ok",
    message: null,
    latencyMs: null,
    jitterMs: null,
    downloadMbps: null,
    uploadMbps: null,
    bytes: 0,
    retryAfterMs: null,
  };
  const notes: string[] = [];
  let invalid = false;
  const limited = (ms: number) => (out.retryAfterMs = Math.max(out.retryAfterMs ?? 0, ms));

  async function direction(name: "Download" | "Upload"): Promise<number | null> {
    const ms = Math.min(limits.speedTestDirectionMs, deadline - performance.now());
    if (ms <= 0) {
      notes.push("Stopped at the time limit for a run");
      return null;
    }
    const r = await transfer(run, name === "Upload", ms);
    if (r.retryAfterMs !== null) limited(r.retryAfterMs);
    if (r.capped) notes.push("Stopped at the data limit for a run");
    if (r.mbps === null) notes.push(`${name} could not be measured`);
    else if (r.failed) notes.push("A request failed");
    const link = run.iface.speedMbps;
    if (r.mbps !== null && link !== null && r.mbps > link) {
      invalid = true;
      notes.push(
        `${name} read ${Math.round(r.mbps)} Mbps, above this computer's ${link} Mbps link, so it is not a valid result`,
      );
      return null;
    }
    return r.mbps;
  }

  try {
    const samples: number[] = [];
    try {
      for (let i = 0; i < limits.speedTestLatencySamples; i++) {
        const t0 = performance.now();
        const res = await request(`${run.base}/__down?bytes=0`, {
          headers: { "user-agent": USER_AGENT },
          dispatcher: run.agent,
          signal: AbortSignal.timeout(
            Math.max(1, Math.min(limits.speedTestLatencyTimeoutMs, Math.ceil(deadline - t0))),
          ),
        });
        const ttfb = performance.now() - t0;
        await res.body.dump();
        if (res.statusCode === 429) {
          limited(retryAfterMs(res.headers["retry-after"]));
          break;
        }
        if (res.statusCode !== 200) throw new Error(`status ${res.statusCode}`);
        const timing = res.headers["server-timing"];
        samples.push(Math.max(0, ttfb - serverTimeMs(typeof timing === "string" ? timing : null)));
      }
    } catch (err) {
      log.warn("speed test latency failed", err instanceof Error ? err.name : "error");
      if (samples.length === 0) {
        return { ...out, status: "failed", message: "Cloudflare could not be reached" };
      }
      notes.push("A request failed or timed out");
    }
    out.latencyMs = percentile(samples, limits.speedTestLatencyPercentile);
    if (samples.length > 1) {
      out.jitterMs =
        samples.slice(1).reduce((a, s, i) => a + Math.abs(s - samples[i]!), 0) /
        (samples.length - 1);
    }
    // A 429 on the latency requests is a 429 on the download endpoint: leave it alone.
    if (out.retryAfterMs === null) out.downloadMbps = await direction("Download");
    else notes.push("Download could not be measured");
    out.uploadMbps = await direction("Upload");
  } finally {
    await run.agent.destroy();
  }

  out.bytes = run.bytes;
  if (out.retryAfterMs !== null) notes.unshift("Cloudflare asked us to slow down");
  const measured = out.latencyMs !== null || out.downloadMbps !== null || out.uploadMbps !== null;
  if (invalid) out.status = "failed";
  else if (out.retryAfterMs !== null) out.status = "rate_limited";
  else if (notes.length) out.status = measured ? "partial" : "failed";
  out.message = notes.length ? [...new Set(notes)].join(". ") : null;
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
  method: r.method,
});

export function createSpeedTest(deps: SpeedTestDeps): SpeedTest {
  const { db } = deps;
  const now = deps.now ?? Date.now;
  let running = false;

  // The minimum gap, or longer when Cloudflare's retry-after said so (stored with the run).
  const nextAllowedAt = (): number | null => {
    const last = speedTestsRepo.latest(db);
    if (!last) return null;
    const at = Math.max(last.finishedAt + limits.speedTestMinGapMs, last.blockedUntil ?? 0);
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
        const { retryAfterMs: wait429, ...o } = await measure(deps);
        const finishedAt = now();
        return toResult(
          speedTestsRepo.insert(db, {
            ...o,
            startedAt,
            finishedAt,
            method: METHOD,
            blockedUntil: wait429 === null ? null : finishedAt + wait429,
          }),
        );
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
