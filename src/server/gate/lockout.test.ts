import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";
import { RouterBusyError, withReadCache } from "../deco/cachedPort.ts";
import type { RouterPort } from "../deco/port.ts";
import { overrideLimits } from "../testing/limits.ts";
import { createLockout, LockoutTimeoutError } from "./lockout.ts";

// A fake clock: sleeping just moves time forward.
function clock() {
  let t = 1_000_000;
  const sleeps: number[] = [];
  return {
    sleeps,
    now: () => t,
    sleep: async (ms: number) => {
      sleeps.push(ms);
      t += ms;
    },
  };
}

let restore: () => void;
beforeEach(() => {
  restore = overrideLimits({
    lockedPortProbeGapMs: 5_000,
    postWriteLockoutMs: 60_000,
    lockNeverClosedCutoffMs: 25_000,
  });
});
afterEach(() => restore());

describe("lockout tracker", () => {
  it("is locked from start() until its window ends or clear()", () => {
    const c = clock();
    const l = createLockout(c);
    expect(l.locked()).toBe(false);
    l.start();
    expect(l.locked()).toBe(true);
    expect(l.until()).toBe(c.now() + 60_000);
    void c.sleep(60_000);
    expect(l.locked()).toBe(false);
    l.start(10_000);
    l.clear();
    expect(l.locked()).toBe(false);
  });

  it("probes no faster than the gap and stops at the first answer", async () => {
    const c = clock();
    const l = createLockout(c);
    l.start();
    let calls = 0;
    const value = await l.waitReady(async () => {
      if (++calls < 4) throw new Error("port shut");
      return "open";
    });
    expect(value).toBe("open");
    expect(calls).toBe(4);
    expect(c.sleeps).toEqual([5_000, 5_000, 5_000, 5_000]);
    expect(l.locked()).toBe(true); // clearing the lock is settle()'s job
  });

  it("gives up when the window ends", async () => {
    const c = clock();
    const l = createLockout(c);
    l.start(12_000);
    let calls = 0;
    await expect(
      l.waitReady(async () => {
        calls++;
        throw new Error("shut");
      }),
    ).rejects.toBeInstanceOf(LockoutTimeoutError);
    expect(calls).toBe(3); // at 5 s, 10 s, 15 s: the last one is past the window
  });

  it("a fatal error stops the wait at once", async () => {
    const c = clock();
    const l = createLockout(c);
    l.start();
    await expect(
      l.waitReady(
        async () => {
          throw new Error("locked");
        },
        { fatal: () => true },
      ),
    ).rejects.toThrow("locked");
  });
});

describe("lockout.settle (hold after a verified write)", () => {
  it("holds until the port has closed and reopened", async () => {
    const c = clock();
    const l = createLockout(c);
    l.start();
    const answers = [true, false, false, true]; // up, shut, shut, back
    let probes = 0;
    await l.settle(async () => answers[probes++]!);
    expect(probes).toBe(4);
    expect(l.locked()).toBe(false);
    expect(c.sleeps.every((ms) => ms === 5_000)).toBe(true);
  });

  it("lets go at the never-closed cutoff when the port stays up", async () => {
    const c = clock();
    const l = createLockout(c);
    l.start();
    let probes = 0;
    await l.settle(async () => (probes++, true));
    expect(probes).toBe(5); // 25 s at one probe per 5 s
    expect(l.locked()).toBe(false);
  });

  it("holdFullWhenNeverClosed: a port that stays up is held for the whole window", async () => {
    const c = clock();
    const l = createLockout(c);
    l.start();
    let probes = 0;
    await l.settle(async () => (probes++, true), { holdFullWhenNeverClosed: true });
    expect(probes).toBe(12); // 60 s window at one probe per 5 s, not 5 at the 25 s cutoff
    expect(l.locked()).toBe(false);
  });

  it("holdFullWhenNeverClosed still lets go once the port closed and reopened", async () => {
    const c = clock();
    const l = createLockout(c);
    l.start();
    const answers = [true, false, true];
    let probes = 0;
    await l.settle(async () => answers[probes++]!, { holdFullWhenNeverClosed: true });
    expect(probes).toBe(3);
  });

  it("gives up when the window ends with the port still shut, and never throws", async () => {
    const c = clock();
    const l = createLockout(c);
    l.start(12_000);
    await l.settle(async () => false);
    expect(l.locked()).toBe(false);
  });

  it("does nothing when there is no lock", async () => {
    const l = createLockout(clock());
    let probes = 0;
    await l.settle(async () => (probes++, true));
    expect(probes).toBe(0);
  });
});

describe("cached-read fallback", () => {
  const inner = (calls: string[]): RouterPort => ({
    read: async (name) => {
      calls.push(name);
      return { name, n: calls.length };
    },
    write: async () => undefined,
  });

  it("serves the last read while locked, without touching the router", async () => {
    const calls: string[] = [];
    const l = createLockout(clock());
    const port = withReadCache(inner(calls), l);
    expect(await port.read("AUTO_LED_GET")).toEqual({ name: "AUTO_LED_GET", n: 1 });
    l.start();
    expect(await port.read("AUTO_LED_GET")).toEqual({ name: "AUTO_LED_GET", n: 1 });
    expect(port.isStale("AUTO_LED_GET")).toBe(true);
    await expect(port.read("DEVICE_LIST_GET")).rejects.toBeInstanceOf(RouterBusyError);
    expect(calls).toEqual(["AUTO_LED_GET"]);
    l.clear();
    expect(await port.read("AUTO_LED_GET")).toEqual({ name: "AUTO_LED_GET", n: 2 });
    expect(port.isStale("AUTO_LED_GET")).toBe(false);
  });
});
