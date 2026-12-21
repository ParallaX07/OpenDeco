import { describe, expect, it } from "vite-plus/test";
import type { DiagSample } from "../../repos/diagSamplesRepo.ts";
import { sample } from "../../repos/diagSamplesFixture.ts";
import {
  bucketSize,
  classifySample,
  deriveOutages,
  downsample,
  summarize,
} from "./historyOutages.ts";

const MIN = 60_000;
const opts = { intervalMs: MIN, gapMs: 3 * MIN, now: 100 * MIN };
const good = (ts: number): DiagSample =>
  sample(ts, { inetStatus: "online", decoLoss: 0, decoMs: 1, v4Loss: 0, v4Ms: 10 });
const isp = (ts: number): DiagSample =>
  sample(ts, { inetStatus: "online", decoLoss: 0, gatewayLoss: 100, v4Loss: 100 });

describe("classifySample", () => {
  it("the Deco saying offline wins, worded by why", () => {
    expect(
      classifySample(sample(0, { inetStatus: "offline", linkStatus: "unplugged" })),
    ).toMatchObject({
      layer: "wan_port",
      cause: "Cable Unplugged",
      source: "deco_offline",
    });
    expect(
      classifySample(
        sample(0, { inetStatus: "offline", linkStatus: "plugged", dialStatus: "disconnected" }),
      ),
    ).toMatchObject({ layer: "pppoe", cause: "No internet session" });
    expect(
      classifySample(
        sample(0, { inetStatus: "offline", linkStatus: "plugged", dialStatus: "connected" }),
      ),
    ).toMatchObject({ layer: "isp_gateway" });
  });

  it("public targets all lost with the Deco answering: ISP beyond vs gateway vs no data on the Deco", () => {
    expect(classifySample(isp(0), true)).toMatchObject({
      layer: "isp_gateway",
      source: "internet_unreachable",
    });
    // The gateway never answered in the range: its silence is not the cause.
    expect(classifySample(isp(0))).toMatchObject({
      layer: "beyond",
      cause: "No internet beyond the Deco",
    });
    expect(classifySample({ ...isp(0), inetStatus: null })).toMatchObject({
      layer: "beyond",
      cause: "Cause unknown (the Deco's status wasn't recorded)",
    });
    expect(classifySample({ ...isp(0), gatewayLoss: 0 })).toMatchObject({
      layer: "beyond",
      cause: "ISP upstream problem",
    });
    expect(classifySample({ ...isp(0), gatewayLoss: null })).toMatchObject({
      cause: "No internet beyond the Deco",
    });
    expect(classifySample({ ...isp(0), decoLoss: 100 })).toMatchObject({
      source: "deco_unreachable",
    });
  });

  it("partial loss, v6-only loss and unmeasured samples are not outages", () => {
    expect(classifySample(sample(0, { v4Loss: 40 }))).toBeNull();
    expect(classifySample(sample(0, { v4Loss: 100, v6Loss: 0 }))).toBeNull();
    expect(classifySample(sample(0))).toBeNull();
    expect(classifySample(good(0))).toBeNull();
  });
});

describe("deriveOutages", () => {
  it("a single dropped sample is one outage ending at the next good sample", () => {
    const { outages, gaps } = deriveOutages(
      [good(0), isp(MIN), good(2 * MIN), good(3 * MIN)],
      opts,
    );
    expect(gaps).toEqual([]);
    expect(outages).toEqual([
      expect.objectContaining({ start: MIN, end: 2 * MIN, layer: "beyond" }),
    ]);
  });

  it("blames the gateway only when it answered earlier in the range", () => {
    const answering = sample(0, { inetStatus: "online", decoLoss: 0, gatewayLoss: 0, v4Loss: 0 });
    const withGateway = deriveOutages([answering, isp(MIN), good(2 * MIN)], opts);
    expect(withGateway.outages[0]).toMatchObject({ layer: "isp_gateway" });
    const without = deriveOutages([good(0), isp(MIN), good(2 * MIN)], opts);
    expect(without.outages[0]).toMatchObject({
      layer: "beyond",
      cause: "No internet beyond the Deco",
    });
  });

  it("flapping (one good sample between) merges; a longer recovery splits", () => {
    const flap = deriveOutages([isp(0), good(MIN), isp(2 * MIN), good(3 * MIN)], opts);
    expect(flap.outages).toHaveLength(1);
    expect(flap.outages[0]).toMatchObject({ start: 0, end: 3 * MIN });
    const split = deriveOutages(
      [isp(0), good(MIN), good(2 * MIN), isp(3 * MIN), good(4 * MIN)],
      opts,
    );
    expect(split.outages).toHaveLength(2);
  });

  it("a panel-down gap is no data, not an outage, and closes an outage at the last sample", () => {
    const { outages, gaps } = deriveOutages(
      [good(0), good(MIN), good(30 * MIN), good(31 * MIN)],
      opts,
    );
    expect(outages).toEqual([]);
    expect(gaps).toEqual([{ from: MIN, to: 30 * MIN }]);
    const cut = deriveOutages([isp(0), isp(MIN), good(30 * MIN)], opts);
    expect(cut.outages).toEqual([expect.objectContaining({ start: 0, end: 2 * MIN })]);
    expect(cut.gaps).toHaveLength(1);
  });

  it("an outage still going at the newest sample is open; a stale one is closed", () => {
    const open = deriveOutages([good(0), isp(98 * MIN), isp(99 * MIN)], opts);
    expect(open.outages[0]).toMatchObject({ start: 98 * MIN, end: null });
    const stale = deriveOutages([good(0), isp(10 * MIN)], opts);
    expect(stale.outages[0]).toMatchObject({ end: 11 * MIN });
  });

  it("Deco offline and ISP beyond are told apart", () => {
    const deco = sample(MIN, {
      inetStatus: "offline",
      linkStatus: "unplugged",
      v4Loss: 100,
      decoLoss: 0,
    });
    const { outages } = deriveOutages([good(0), deco, isp(2 * MIN), good(3 * MIN)], opts);
    // One interval, first cause kept.
    expect(outages).toHaveLength(1);
    expect(outages[0]).toMatchObject({ source: "deco_offline", layer: "wan_port" });
    const only = deriveOutages([good(0), isp(MIN), good(2 * MIN)], opts).outages[0]!;
    expect(only.source).toBe("internet_unreachable");
  });
});

describe("downsample and summarize", () => {
  const rows = [good(0), isp(MIN), good(2 * MIN), good(3 * MIN)];

  it("buckets to at most the point limit and marks buckets with an outage", () => {
    expect(bucketSize(0, 500 * MIN, MIN, 500)).toBe(MIN);
    expect(bucketSize(0, 1000 * MIN, MIN, 500)).toBe(2 * MIN);
    const pts = downsample(rows, 0, 2 * MIN);
    expect(pts).toHaveLength(2);
    expect(pts[0]).toMatchObject({ ts: 0, down: true, inet: "online" });
    expect(pts[0]!.v4).toEqual({ ms: 10, lossPct: 50 });
    expect(pts[1]!.down).toBe(false);
  });

  it("uptime, outage time and mean latency/loss", () => {
    const { outages } = deriveOutages(rows, opts);
    const s = summarize(rows, outages, opts.now);
    expect(s).toMatchObject({ samples: 4, uptimePct: 75, outageCount: 1, outageMs: MIN });
    expect(s.targets.v4).toEqual({ ms: 10, lossPct: 25 });
    expect(s.targets.v6).toEqual({ ms: null, lossPct: null });
    expect(summarize([], [], 0).uptimePct).toBeNull();
  });
});
