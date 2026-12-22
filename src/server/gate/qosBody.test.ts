import { describe, expect, it } from "vite-plus/test";
import {
  bandwidthProblem,
  bandwidthStateProblem,
  bandwidthUndoCompares,
  reportSettingProblem,
} from "./qosBody.ts";

const body = {
  enable: true,
  has_set_bandwidth: true,
  bandwidth_mode: "custom",
  upstream_bandwidth: 102_400,
  downstream_bandwidth: 102_400,
  upstream_bandwidth_max: 1_024_000,
  downstream_bandwidth_max: 1_024_000,
};

describe("bandwidth body", () => {
  it("takes the app's template, on or off", () => {
    expect(bandwidthProblem(body)).toBeNull();
    expect(bandwidthProblem({ ...body, enable: false })).toBeNull();
    expect(bandwidthProblem({ ...body, upstream_bandwidth: 1024 })).toBeNull();
  });
  it.each([
    ["under 1 Mbps down", { downstream_bandwidth: 1023 }],
    ["the stored 100 placeholder", { enable: false, upstream_bandwidth: 100 }],
    ["above the maximum", { upstream_bandwidth: 1_024_001 }],
    ["speedtest mode", { bandwidth_mode: "speedtest" }],
    ["a fraction", { upstream_bandwidth: 2048.5 }],
    ["an extra field", { network_services: [] }],
  ])("refuses %s", (_name, change) => {
    expect(bandwidthProblem({ ...body, ...change })).not.toBeNull();
  });
  it("holds the maxima to the Deco's own", () => {
    expect(bandwidthStateProblem(body, body)).toBeNull();
    expect(bandwidthStateProblem(body, { ...body, upstream_bandwidth_max: 512_000 })).toMatch(
      /maximum/,
    );
  });
  it("an undo compares the rates only when there were some", () => {
    const unset = { has_set_bandwidth: false, upstream_bandwidth: 100, downstream_bandwidth: 100 };
    expect(bandwidthUndoCompares("enable", unset)).toBe(true);
    expect(bandwidthUndoCompares("upstream_bandwidth", unset)).toBe(false);
    expect(bandwidthUndoCompares("has_set_bandwidth", body)).toBe(false);
    expect(bandwidthUndoCompares("downstream_bandwidth", body)).toBe(true);
  });
  it("the report switch sends only {enable}", () => {
    expect(reportSettingProblem({ enable: false })).toBeNull();
    expect(reportSettingProblem({ enable: false, clear: true })).not.toBeNull();
    expect(reportSettingProblem({ enable: "false" })).not.toBeNull();
  });
});
