import { describe, expect, it } from "vite-plus/test";
import {
  AUTO_REVERT_NOTE,
  ipv6AutoRevertNote,
  LAN_AUTO_REVERT_NOTE,
  wanAutoRevertNote,
} from "../shared/cadence.ts";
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

// The confirm dialogs name a longest time until the old settings are sent back. It must not be
// below the waits it depends on: one post-write budget for the read-back (or the late apply), one
// for the PPPoE check, one for the undo's own wait, plus the settles and the Keep window.
describe("the longest revert time the confirmations name", () => {
  const stated = (text: string) => Number(/at most about ([\d.]+) minutes/.exec(text)![1]) * 60_000;
  const hold = limits.postWriteLockoutMs;
  const sum = (confirmMs: number, lateApplyMs = 0) =>
    Math.max(hold, lateApplyMs) + confirmMs + hold;
  const wan = sum(limits.rollbackConfirmMs) + limits.wanReadbackSettleMs;

  it.each([
    ["WAN", AUTO_REVERT_NOTE, wan, "7"],
    [
      "IPv4 on PPPoE",
      wanAutoRevertNote(true),
      wan + limits.wanPppoeSettleMs + limits.wanPppoeCheckMaxMs,
      "10",
    ],
    [
      "LAN IP and DHCP",
      LAN_AUTO_REVERT_NOTE,
      sum(limits.lanRollbackConfirmMs, limits.lanLateApplyWaitMs),
      "10",
    ],
    ["IPv6", ipv6AutoRevertNote(), sum(limits.ipv6RollbackConfirmMs), "8"],
    ["IPv6 own login", ipv6AutoRevertNote(true), sum(limits.rollbackConfirmMs), "6.5"],
  ])("%s", (_what, text, least, minutes) => {
    expect(stated(text)).toBeGreaterThanOrEqual(least);
    expect(text).toContain(`at most about ${minutes} minutes`);
  });
});
