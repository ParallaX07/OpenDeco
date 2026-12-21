// The NAT/DDNS/routes/LAN writes apply after the Deco answers (UPnP off, job 63, 2026-12-21):
// a read-back that still shows the old value is read again a few times before "not applied".

import { describe, expect, it } from "vite-plus/test";
import { makeTempDb } from "../db/testDb.ts";
import { createGate } from "./jobs.ts";
import { createLockout } from "./lockout.ts";
import { overrideLimits } from "../testing/limits.ts";

async function runWith(appliesOnRead: number, area = "nat") {
  const t = makeTempDb();
  const restore = overrideLimits({
    minRequestGapMs: 0,
    lockedPortProbeGapMs: 5,
    postWriteLockoutMs: 200,
    lanReadbackSettleMs: 5,
    lanReadbackTries: 3,
  });
  let wrote = false;
  let readsAfter = 0;
  const gate = createGate({
    db: t.db,
    port: {
      read: async () => {
        if (!wrote) return { enable: true };
        return { enable: ++readsAfter < appliesOnRead };
      },
      write: async () => void (wrote = true),
    } as never,
    mode: "fake",
    session: {
      status: () => ({ readOnly: false, firmware: null }) as never,
      probeReachable: async () => true,
    },
    lockout: createLockout(),
    enabledAreas: [area],
    allowUnverified: true,
  });
  try {
    const job = await gate.submit({
      area,
      write: "UPNP_SET",
      read: "UPNP_GET",
      body: { operation: "set", params: { enable: false } },
      paths: ["enable"],
      restore: () => ({ operation: "set", params: { enable: true } }),
    }).finished;
    return { job, readsAfter, stopped: gate.writesStopped() };
  } finally {
    restore();
    t.cleanup();
  }
}

describe("late-applying writes", () => {
  it("reads again until the change shows up", async () => {
    const r = await runWith(3);
    expect(r.job.state, r.job.error ?? undefined).toBe("done");
    expect(r.readsAfter).toBe(3);
  });

  it("still fails as not applied, and stops writes, when it never shows up", async () => {
    const r = await runWith(99);
    expect(r.job.state).toBe("failed");
    expect(r.job.error).toMatch(/not applied/);
    expect(r.readsAfter).toBe(4); // the first read-back + lanReadbackTries
    expect(r.stopped).not.toBeNull();
  });
});
