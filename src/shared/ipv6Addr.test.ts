import { describe, expect, it } from "vite-plus/test";
import { shortV6, strip64 } from "./ipv6Addr.ts";

describe("shortV6", () => {
  const prefix = "2001:db8:1:2::1";
  it("keeps only the last two groups on the shared /64", () => {
    expect(shortV6("2001:db8:1:2:e960:4967:e9c5:6f06", prefix)).toBe("…e9c5:6f06");
    expect(shortV6("2001:db8:1:2::6", prefix)).toBe("…0:6");
  });
  it("keeps the start and the end of an address off the prefix", () => {
    expect(shortV6("2001:db8:1:3:e960:4967:e9c5:6f06", prefix)).toBe("2001…e9c5:6f06");
    expect(shortV6("fe80::a1b2:c3d4:e5f6:789", null)).toBe("fe80…e5f6:789");
    // Already as short as that: left as written.
    expect(shortV6("fe80::1", prefix)).toBe("fe80::1");
  });
  it("strips only a /64 length", () => {
    expect(strip64("2001:db8::2/64")).toBe("2001:db8::2");
    expect(strip64("2001:db8::2/48")).toBe("2001:db8::2/48");
  });
});
