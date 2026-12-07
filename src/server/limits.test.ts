import { describe, expect, it } from "vite-plus/test";
import { limits } from "./limits.ts";

describe("limits", () => {
  it("keeps the router-facing floors from docs/safety.md", () => {
    expect(limits.fastPollMs).toBeGreaterThanOrEqual(30_000);
    expect(limits.slowPollMs).toBeGreaterThanOrEqual(5 * 60_000);
    expect(limits.minRequestGapMs).toBeGreaterThanOrEqual(400);
    expect(limits.lockedPortProbeGapMs).toBeGreaterThanOrEqual(5_000);
    expect(limits.postWriteLockoutMs).toBe(150_000);
    expect(limits.loginAttemptsBeforeLock).toBe(1);
  });
});
