import { describe, expect, it } from "vite-plus/test";
import type { RouterPort } from "./port.ts";
import { withReadCache } from "./cachedPort.ts";

describe("withReadCache", () => {
  it("serves a remembered read-back during the lockout, not the older read", async () => {
    let locked = false;
    const raw: RouterPort = { read: async () => "pre", write: async () => undefined };
    const port = withReadCache(raw, { locked: () => locked });
    await port.read("L");
    locked = true;
    port.remember("L", "post");
    expect(await port.read("L")).toBe("post");
  });
});
