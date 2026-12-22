import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { makeTempDb } from "../../db/testDb.ts";
import { limits } from "../../limits.ts";
import { diagSamplesRepo } from "../../repos/diagSamplesRepo.ts";
import type { DiagnosticsProbe, PingStats } from "../connectivity/connectivity.ts";
import type { ReadResult } from "../reads.ts";
import { createHistoryLoop } from "./historyLoop.ts";

const t = makeTempDb();
afterAll(() => t.cleanup());
beforeEach(() => {
  t.db.$client.exec("DELETE FROM diag_samples;");
  vi.useFakeTimers();
  vi.setSystemTime(1_000_000_000_000);
});
afterEach(() => vi.useRealTimers());

const ok = (avg: number, loss = 0): PingStats => ({
  status: "ok",
  sent: 3,
  received: loss === 100 ? 0 : 3,
  lossPct: loss,
  rttMinMs: avg,
  rttAvgMs: loss === 100 ? null : avg,
  rttMaxMs: avg,
  tooBig: false,
  mtu: null,
  noRoute: false,
});

function fakeProbe(over: Partial<DiagnosticsProbe> = {}) {
  const pings: string[] = [];
  const probe: DiagnosticsProbe = {
    ping: async () => "reply",
    resolve: async () => true,
    pingStats: async (h) => {
      pings.push(h);
      return h === "203.0.113.3" ? ok(5) : h.startsWith("2606") ? ok(30) : ok(10);
    },
    tracepath: async () => ({ status: "unavailable" }),
    lookup: async () => ({ status: "ok", ms: 7, addresses: 1, code: null }),
    icmpMode: async () => "datagram",
    ...over,
  };
  return { probe, pings };
}

const cache = (map: Record<string, unknown>, ageMs = 0) => ({
  peek: (name: string): ReadResult | null =>
    name in map ? { value: map[name], readAt: Date.now() - ageMs, stale: false } : null,
});
const targets = {
  publicV4: ["1.1.1.1", "8.8.8.8"],
  publicV6: ["2606:4700:4700::1111"],
  dnsName: "example.com",
};
const internet = {
  link_status: "plugged",
  ipv4: { inet_status: "online", dial_status: "connected", ip_info: { gateway: "203.0.113.3" } },
};
const rows = () => diagSamplesRepo.range(t.db, 0, Number.MAX_SAFE_INTEGER);

describe("history loop", () => {
  // Cable pull, 22 Dec 2026: a status read 89 s before still said "online".
  it("leaves out a Deco status older than one round", async () => {
    const loop = createHistoryLoop({
      db: t.db,
      probe: fakeProbe().probe,
      reads: cache({ INTERNET_GET: internet }, 89_000),
      targets,
    });
    await loop.tick();
    expect(rows().at(-1)!.inetStatus).toBeNull();
  });

  it("stores one sample per round from the cached Deco status and the probes", async () => {
    const { probe, pings } = fakeProbe();
    const loop = createHistoryLoop({
      db: t.db,
      probe,
      reads: cache({
        INTERNET_GET: internet,
        IPV4_GET: { lan: { ip_info: { ip: "192.168.68.1" } } },
        IPV6_GET: { enable_ipv6: true },
      }),
      targets,
    });
    await loop.tick();
    expect(rows()).toEqual([
      expect.objectContaining({
        inetStatus: "online",
        dialStatus: "connected",
        linkStatus: "plugged",
        decoMs: 10,
        decoLoss: 0,
        gatewayMs: 5,
        v4Ms: 10,
        v4Loss: 0,
        v6Ms: 30,
        dnsMs: 7,
        dnsLoss: 0,
      }),
    ]);
    expect(pings).toEqual(
      expect.arrayContaining(["192.168.68.1", "203.0.113.3", "1.1.1.1", "8.8.8.8"]),
    );
  });

  it("leaves the Deco columns empty when its status is not fresh, skips v6 when off, never reads the router", async () => {
    const { probe, pings } = fakeProbe();
    const loop = createHistoryLoop({
      db: t.db,
      probe,
      reads: cache(
        { INTERNET_GET: internet, IPV6_GET: { enable_ipv6: false } },
        limits.diagHistoryDecoMaxAgeMs + 1,
      ),
      targets,
    });
    await loop.tick();
    expect(rows()[0]).toMatchObject({
      inetStatus: null,
      dialStatus: null,
      linkStatus: null,
      v6Ms: null,
      v6Loss: null,
    });
    expect(pings.some((h) => h.startsWith("2606"))).toBe(false);
    expect(rows()[0]!.v4Ms).toBe(10);
  });

  it("records an unreachable internet as 100% loss and an unavailable probe as null", async () => {
    const down = fakeProbe({
      pingStats: async (h) =>
        h === "1.1.1.1" || h === "8.8.8.8" ? ok(0, 100) : { status: "unavailable" },
      lookup: async () => ({ status: "fail", ms: null, addresses: 0, code: "ETIMEOUT" }),
    });
    await createHistoryLoop({ db: t.db, probe: down.probe, reads: cache({}), targets }).tick();
    expect(rows()[0]).toMatchObject({ v4Loss: 100, v4Ms: null, dnsLoss: 100, decoLoss: null });
  });

  it("runs on the interval, never overlaps itself, survives a failing round and stops cleanly", async () => {
    let calls = 0;
    let active = 0;
    let maxActive = 0;
    const { probe } = fakeProbe({
      lookup: async () => {
        calls++;
        active++;
        maxActive = Math.max(maxActive, active);
        await new Promise((r) => setTimeout(r, limits.diagHistoryIntervalMs * 1.5));
        active--;
        if (calls === 1) throw new Error("boom");
        return { status: "ok", ms: 1, addresses: 1, code: null };
      },
    });
    const loop = createHistoryLoop({ db: t.db, probe, reads: cache({}), targets });
    loop.start();
    loop.start(); // a second start is a no-op
    await vi.advanceTimersByTimeAsync(limits.diagHistoryIntervalMs * 1.5);
    expect(calls).toBe(1);
    await vi.advanceTimersByTimeAsync(limits.diagHistoryIntervalMs * 3);
    expect(calls).toBeGreaterThanOrEqual(2);
    expect(maxActive).toBe(1);
    expect(rows().length).toBeGreaterThanOrEqual(2);
    loop.stop();
    const n = calls;
    await vi.advanceTimersByTimeAsync(limits.diagHistoryIntervalMs * 10);
    expect(calls).toBe(n);
  });
});
