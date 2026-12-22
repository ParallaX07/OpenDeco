import { describe, expect, it } from "vite-plus/test";
import { formatMbps, formatMs } from "./speedFormat";

describe("speed formatting", () => {
  it("formats Mbps and ms", () => {
    expect(formatMbps(93.456)).toBe("93.5 Mbps");
    expect(formatMbps(940.2)).toBe("940 Mbps");
    expect(formatMbps(null)).toBe("-");
    expect(formatMs(12.34)).toBe("12.3 ms");
    expect(formatMs(null)).toBe("-");
  });
});
