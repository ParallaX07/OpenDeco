import { describe, expect, it } from "vite-plus/test";
import { makeStatus } from "@/test/fixtures";
import { modeSummary } from "./ModeChip";
import { pageWidth } from "./nav";

describe("modeSummary", () => {
  it("says which Deco and lists the write areas only in the detail", () => {
    const s = modeSummary(makeStatus({ decoMode: "fake", writes: ["led", "ipv6"] }));
    expect(s).toMatchObject({ mode: "Demo", state: "Changes on" });
    expect(s.detail).toContain("led, ipv6");
  });

  it.each([
    ["writes off", { writes: [] }],
    ["writes stopped", { writesStopped: { reason: "x", jobId: 1, at: 1 }, writes: ["led"] }],
    ["firmware changed", { deco: { readOnly: true }, writes: ["led"] }],
  ])("is Read-only when %s", (_, over) => {
    const s = modeSummary(makeStatus({ decoMode: "live", ...over }));
    expect(s).toMatchObject({ mode: "Live", state: "Read-only" });
  });
});

describe("pageWidth", () => {
  it("gives column screens the wide width and the rest one reading column", () => {
    expect(pageWidth("/")).toBe(pageWidth("/clients"));
    expect(pageWidth("/more/lan-ip")).not.toBe(pageWidth("/"));
  });
});
