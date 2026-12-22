import { describe, expect, it } from "vite-plus/test";
import { nextRun } from "./nextRun.ts";

const utc = (s: string) => Date.parse(`${s}Z`);
const iso = (t: number) => new Date(t).toISOString().slice(0, 16);
const ALL = [0, 1, 2, 3, 4, 5, 6];
const LONDON = "Europe/London";

describe("nextRun", () => {
  it("is strictly after, in the zone, on the chosen weekdays (0 = Monday)", () => {
    // 22 Dec 2026 is a Tuesday; Europe/London is UTC+6.
    const at = (after: string, days: number[]) =>
      iso(nextRun(days, 23 * 60, "Europe/London", utc(after)));
    expect(at("2026-12-22T10:00", [1])).toBe("2026-12-22T17:00");
    expect(at("2026-12-22T17:00", [1])).toBe("2026-12-29T17:00");
    expect(at("2026-12-22T10:00", [0, 4])).toBe("2026-12-25T17:00");
    // The local date is already Wednesday though UTC is still Tuesday.
    expect(iso(nextRun([2], 30, "Europe/London", utc("2026-12-22T18:00")))).toBe("2026-12-22T18:30");
  });

  it("runs a time skipped by spring forward at the first minute after the gap", () => {
    // 28 Mar 2027: 01:00 GMT jumps to 02:00 BST, so 01:30 does not exist.
    const first = nextRun(ALL, 90, LONDON, utc("2027-03-27T12:00"));
    expect(iso(first)).toBe("2027-03-28T01:00");
    // The next day it is 01:30 BST again.
    expect(iso(nextRun(ALL, 90, LONDON, first))).toBe("2027-03-29T00:30");
  });

  it("runs a time repeated by fall back once, the first time", () => {
    // 25 Oct 2026: 02:00 BST goes back to 01:00 GMT, so 01:30 happens twice.
    const first = nextRun(ALL, 90, LONDON, utc("2026-10-24T12:00"));
    expect(iso(first)).toBe("2026-10-25T00:30");
    expect(iso(nextRun(ALL, 90, LONDON, first))).toBe("2026-10-26T01:30");
    // Nor when looked at between the two 01:30s.
    expect(iso(nextRun(ALL, 90, LONDON, utc("2026-10-25T01:00")))).toBe("2026-10-26T01:30");
  });
});
