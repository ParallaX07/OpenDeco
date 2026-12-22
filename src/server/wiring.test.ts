import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";
import { makeTempDb } from "./db/testDb.ts";
import { withReadCache } from "./deco/cachedPort.ts";
import { loadFixtures } from "./deco/fake/fixtures.ts";
import type { RouterPort } from "./deco/port.ts";
import { createGate } from "./gate/jobs.ts";
import { createLockout } from "./gate/lockout.ts";
import { overrideLimits } from "./testing/limits.ts";
import { stubSession } from "./testing/panel.ts";
import { createAppPort, createGatePort } from "./wiring.ts";

const LED = loadFixtures().reads.get(0x401a) as Record<string, unknown>;

let t: ReturnType<typeof makeTempDb>;
let restore: () => void;
beforeEach(() => {
  t = makeTempDb();
  restore = overrideLimits({
    postWriteLockoutMs: 200,
    lockNeverClosedCutoffMs: 10,
    lockedPortProbeGapMs: 5,
    minRequestGapMs: 0,
  });
});
afterEach(() => {
  restore();
  t.cleanup();
});

// A router that ignores writes, and on a write drops a "success" value into the
// cached port, as if some other path had remembered it.
function setup(buildGate: "gatePort" | "cachedPort") {
  const lockout = createLockout();
  let rawReads = 0;
  const raw: RouterPort = {
    async read() {
      rawReads++;
      return structuredClone(LED);
    },
    async write() {
      cached.remember("AUTO_LED_GET", { ...LED, enable: false });
    },
  };
  const cached = withReadCache(raw, lockout);
  const held = { reads: false };
  const gatePort = createGatePort(raw, cached, lockout, () => ({ holdsReads: () => held.reads }));
  const session = stubSession();
  const gate = createGate({
    db: t.db,
    mode: "fake",
    port: buildGate === "gatePort" ? gatePort : cached,
    session: { status: () => session.status() as never, probeReachable: async () => true },
    lockout,
    enabledAreas: ["led"],
    allowUnverified: true, // tests only
  });
  return { gate, cached, gatePort, lockout, held, rawReads: () => rawReads };
}

const spec = () => ({
  area: "led",
  write: "AUTO_LED_SET",
  read: "AUTO_LED_GET",
  body: { operation: "set", params: { ...LED, enable: false } },
  paths: ["enable"],
  restore: (snapshot: unknown) => ({
    operation: "set",
    params: snapshot as Record<string, unknown>,
  }),
});

describe("gate port", () => {
  it("reads the router during the lockout; a remembered value never satisfies verify", async () => {
    const s = setup("gatePort");
    const job = await s.gate.submit(spec()).finished;
    expect(job.state).not.toBe("done");
    expect(s.rawReads()).toBeGreaterThanOrEqual(2); // snapshot and read-back
  });

  it("the check above fails if the gate is built on the cached port", async () => {
    const s = setup("cachedPort");
    expect((await s.gate.submit(spec()).finished).state).toBe("done");
  });

  it("a reboot or Optimize watch that outlasts the lockout still feeds the cache", async () => {
    const s = setup("gatePort");
    s.cached.remember("AUTO_LED_GET", "old");
    s.held.reads = true;
    await s.gatePort.write("AUTO_LED_SET", { operation: "set", params: {} }, {} as never);
    s.cached.remember("AUTO_LED_GET", "old");
    await s.gatePort.read("AUTO_LED_GET"); // a watch read, the lockout not running
    s.lockout.start();
    expect(await s.cached.read("AUTO_LED_GET")).toEqual(LED);
  });

  it("copies only post-write reads into the cache", async () => {
    const s = setup("gatePort");
    s.cached.remember("AUTO_LED_GET", "old");
    s.lockout.start();
    await s.gatePort.read("AUTO_LED_GET"); // a snapshot read: no write sent yet
    expect(await s.cached.read("AUTO_LED_GET")).toBe("old");
  });
});

describe("app port", () => {
  it("answers from the cache while the gate watches a reboot, though the lockout is over", async () => {
    let reads = 0;
    let watched = false;
    const raw: RouterPort = { read: async () => ++reads, write: async () => undefined };
    const port = createAppPort(raw, createLockout(), () => ({ holdsReads: () => watched }));
    await port.read("DEVICE_LIST_GET");
    watched = true;
    expect(await port.read("DEVICE_LIST_GET")).toBe(1);
    await expect(port.read("WIRELESS_GET")).rejects.toThrow("busy");
    expect(reads).toBe(1);
  });
});
