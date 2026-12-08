import { describe, expect, it } from "vite-plus/test";
import { connectionTypeLabel, formatSpeed } from "./format";

describe("formatSpeed", () => {
  it("uses KB/s below 1000 and MB/s above", () => {
    expect(formatSpeed(0)).toBe("0 KB/s");
    expect(formatSpeed(812.4)).toBe("812 KB/s");
    expect(formatSpeed(1536)).toBe("1.5 MB/s");
  });
});

describe("connectionTypeLabel", () => {
  it("cases known types and passes others through", () => {
    expect(connectionTypeLabel("pppoe")).toBe("PPPoE");
    expect(connectionTypeLabel("dhcp")).toBe("Dynamic IP");
    expect(connectionTypeLabel("static")).toBe("Static IP");
    expect(connectionTypeLabel("weird")).toBe("weird");
    expect(connectionTypeLabel(null)).toBe("n/a");
  });
});
