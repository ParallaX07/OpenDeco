import type { HistoryOutage } from "@shared/schemas/diagnostics";
import { describe, expect, it } from "vite-plus/test";
import { formatDuration, formatUptime, gapBands, outageBands } from "./historyFormat";

const outage = (start: number, end: number | null) =>
  ({ start, end, layer: "path", cause: "x", source: "deco_offline" }) as HistoryOutage;

describe("formatDuration", () => {
  it("reads seconds, minutes, hours and days", () => {
    expect(formatDuration(45_000)).toBe("45 s");
    expect(formatDuration(12 * 60_000)).toBe("12 min");
    expect(formatDuration(125 * 60_000)).toBe("2 h 5 min");
    expect(formatDuration(27 * 3_600_000)).toBe("1 d 3 h");
  });
});

describe("formatUptime", () => {
  it("never rounds up to 100", () => {
    expect(formatUptime(99.999)).toBe("99.99 %");
    expect(formatUptime(100)).toBe("100 %");
    expect(formatUptime(null)).toBe("n/a");
  });
});

describe("bands", () => {
  it("clips to the window and runs an open outage to the end", () => {
    expect(outageBands([outage(50, 150), outage(900, null), outage(0, 5)], 100, 1000)).toEqual([
      { x1: 100, x2: 150 },
      { x1: 900, x2: 1000 },
    ]);
  });
  it("clips gaps", () => {
    expect(gapBands([{ from: 90, to: 200 }], 100, 1000)).toEqual([{ x1: 100, x2: 200 }]);
  });
});
