import { describe, expect, it } from "vite-plus/test";
import { makeStatus } from "@/test/fixtures";
import { buildNotices } from "./notices";

describe("buildNotices: writes stopped", () => {
  it("keeps the detail generic: the job may be a revert that went fine", () => {
    const [first] = buildNotices(
      makeStatus({
        writesStopped: {
          reason:
            "live script stopped: IPv4 was offline after the step (link connected, internet offline)",
          jobId: 61,
          at: 1,
        },
      }),
    );
    expect(first?.key).toBe("writes-stopped");
    expect(first?.detail).toBe(
      "Writes were stopped after job 61. Check the Deco app, then clear the stop.",
    );
    expect(first?.detail).not.toMatch(/failed verification/);
  });
});
