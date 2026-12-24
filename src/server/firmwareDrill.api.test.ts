// Drill: what the panel does when the Deco's firmware or SSH host key changes, end to end
// through the Hono app against the fake Deco. The firmware is checked on every new link, so
// the drill cuts the link (as the reboot after an update would) after each change. Waits are
// shrunk in limits.ts; nothing else is stubbed.

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vite-plus/test";
import { jobStartedSchema } from "../shared/schemas/ipv6.ts";
import { ledViewSchema } from "../shared/schemas/nodes.ts";
import { statusSchema } from "../shared/schemas/status.ts";
import { makeTempDb } from "./db/testDb.ts";
import { DEFAULT_BEHAVIOR, startFakeDeco, type FakeDeco } from "./deco/fake/index.ts";
import { EXPECTED_FIRMWARE, getEntry } from "./deco/registry.ts";
import { limits } from "./limits.ts";
import { loginLockRepo } from "./repos/loginLockRepo.ts";
import { writeJobsRepo } from "./repos/writeJobsRepo.ts";
import { overrideLimits } from "./testing/limits.ts";
import { panelStack } from "./testing/soak.ts";

const OP_LED_SET = getEntry("AUTO_LED_SET")!.opcode;
const NEW_FIRMWARE = "1.9.0";

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

let fake: FakeDeco;
let t: ReturnType<typeof makeTempDb>;
let restoreLimits: () => void;
let stack: Awaited<ReturnType<typeof panelStack>>;

beforeAll(async () => {
  fake = await startFakeDeco();
});
afterAll(() => fake.stop());
beforeEach(async () => {
  restoreLimits = overrideLimits({
    fastPollMs: 10,
    slowPollMs: 10,
    staleServeMaxMs: 0,
    readFailureBackoffMs: 5,
    minRequestGapMs: 1,
    lockedPortProbeGapMs: 5,
    lockNeverClosedCutoffMs: 25,
    postWriteLockoutMs: 1_000,
  });
  fake.set({ ...DEFAULT_BEHAVIOR });
  fake.resetStats();
  fake.resetState();
  t = makeTempDb();
  stack = await panelStack(t.db, fake);
});
afterEach(async () => {
  await stack.close();
  restoreLimits();
  t.cleanup();
});

const status = async () => statusSchema.parse(await (await stack.api("/api/status")).json()).deco;

// Past the read cache and the reconnect gap, so the next screen read goes to the Deco.
const nextPoll = () => sleep(limits.slowPollMs + limits.lockedPortProbeGapMs + 5);

async function readLed() {
  await nextPoll();
  return stack.api("/api/led");
}

async function ledScreen() {
  const res = await readLed();
  expect(res.status).toBe(200);
  const view = ledViewSchema.parse(await res.json());
  expect(view.stale).toBeFalsy();
  return view;
}

// The Deco reboots: the link dies, and the next screen read logs in again.
async function reboot() {
  fake.dropConnections();
  await sleep(20);
  return readLed();
}

// The same, for a Deco that comes back: a busy machine may notice the dead link late, so the
// first read can still land on it.
async function rebootAndRecover() {
  const fresh = async (res: Awaited<ReturnType<typeof readLed>>) =>
    res.status === 200 && !ledViewSchema.parse(await res.json()).stale;
  let ok = await fresh(await reboot());
  for (let i = 0; i < 50 && !ok; i++) ok = await fresh(await readLed());
  expect(ok).toBe(true);
}

// The Deco cannot be read: the last answer marked stale, or (none cached) 503. Never fresh.
async function notFresh(res: Awaited<ReturnType<typeof readLed>>) {
  if (res.status === 503) return;
  expect(res.status).toBe(200);
  expect(ledViewSchema.parse(await res.json()).stale).toBe(true);
}

// Switches the LED mode and returns the finished job.
async function switchLed() {
  const mode = (await ledScreen()).mode === "on" ? "scheduled" : "on";
  const res = await stack.api("/api/led/save", { method: "POST", body: { mode } });
  expect(res.status).toBe(202);
  const { jobId } = jobStartedSchema.parse(await res.json());
  await stack.gate.settled();
  return writeJobsRepo.get(t.db, jobId)!;
}

const accept = (fingerprint: string) =>
  stack.api("/api/session/accept-host-key", { method: "POST", body: { fingerprint } });

describe("firmware change drill", () => {
  it("another firmware makes the panel read-only until a link shows the verified one", async () => {
    await ledScreen();
    expect(await status()).toMatchObject({
      state: "connected",
      readOnly: false,
      readOnlyReason: null,
      firmware: EXPECTED_FIRMWARE,
    });
    expect((await switchLed()).state).toBe("done");
    expect(fake.stats.writes).toBe(1);

    fake.set({ firmware: NEW_FIRMWARE });
    await rebootAndRecover();
    expect(await status()).toMatchObject({
      state: "connected",
      readOnly: true,
      readOnlyReason: `firmware differs from the verified ${EXPECTED_FIRMWARE}`,
      firmware: NEW_FIRMWARE,
    });
    const refused = await switchLed();
    expect(refused.state).toBe("failed");
    expect(refused.error).toContain("read-only");
    expect(fake.stats.requests[OP_LED_SET]).toBe(1); // still only the healthy write
    expect(fake.stats.writes).toBe(1);
    await ledScreen(); // reads keep working

    // The rule is per link: nothing is latched once the verified firmware is back.
    fake.set({ firmware: undefined });
    await rebootAndRecover();
    expect(await status()).toMatchObject({ readOnly: false, firmware: EXPECTED_FIRMWARE });
    expect((await switchLed()).state).toBe("done");
    expect(fake.stats.writes).toBe(2);
  });

  it("a changed host key is refused, without a login, until the user accepts it", async () => {
    await ledScreen();
    const { a, b } = fake.hostKeys;
    expect((await status()).pinnedFingerprint).toBe(a.ecdsa);
    const before = { ...fake.stats };

    fake.set({ hostKeySet: "b" });
    await reboot();
    for (let i = 0; i < 3; i++) {
      await notFresh(await readLed());
      const save = await stack.api("/api/led/save", { method: "POST", body: { mode: "on" } });
      expect(save.status).not.toBe(202);
      expect(await status()).toMatchObject({
        state: "host_key_changed",
        readOnly: true,
        pinnedFingerprint: a.ecdsa,
        seenFingerprint: b.ecdsa,
      });
    }
    // One handshake saw the new key; the password never left and nothing tried again.
    expect(fake.stats.connections).toBe(before.connections + 1);
    expect(fake.stats.authAttempts).toBe(before.authAttempts);
    expect(fake.stats.writes).toBe(0);
    expect(loginLockRepo.get(t.db).locked).toBe(false);

    expect((await accept(a.ecdsa)).status).toBe(400); // not the key that is waiting
    expect((await status()).state).toBe("host_key_changed");
    expect((await accept(b.ecdsa)).status).toBe(200);
    await ledScreen();
    expect(await status()).toMatchObject({
      state: "connected",
      readOnly: false,
      pinnedFingerprint: b.ecdsa,
      seenFingerprint: null,
    });
    expect(fake.stats.authAttempts).toBe(before.authAttempts + 1);

    // The old key is now the changed one.
    fake.set({ hostKeySet: "a" });
    await reboot();
    await notFresh(await readLed());
    expect(await status()).toMatchObject({
      state: "host_key_changed",
      pinnedFingerprint: b.ecdsa,
      seenFingerprint: a.ecdsa,
    });
    expect(fake.stats.authAttempts).toBe(before.authAttempts + 1);
    expect(loginLockRepo.get(t.db).locked).toBe(false);
  });
});
