// The session end to end: DecoSession -> Transport -> real ssh2 -> the fake
// Deco, with a temp SQLite for the pin and the login lock.

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vite-plus/test";
import { makeTempDb } from "../db/testDb.ts";
import { loginLockRepo } from "../repos/loginLockRepo.ts";
import { settingsRepo } from "../repos/settingsRepo.ts";
import { createRouter } from "./router.ts";
import { parseEnv } from "../env.ts";
import { DEFAULT_BEHAVIOR, startFakeDeco, type FakeDeco } from "./fake/index.ts";
import { overrideLimits } from "../testing/limits.ts";
import { loadFixtures } from "./fake/fixtures.ts";
import { createLivePort } from "./port.ts";
import { EXPECTED_FIRMWARE } from "./registry.ts";
import {
  DecoSession,
  HOST_KEY_SETTING,
  SessionRefusedError,
  SessionUnavailableError,
  SingleLoginEndedError,
} from "./session.ts";
import { discover } from "./tdp.ts";
import { mintGateTicket } from "./ticket.ts";
import {
  AuthRejectedError,
  DeviceByeError,
  HostKeyMismatchError,
  SshConnectError,
} from "./transport.ts";

const OP_DEVICES = 0x400f;
const OP_CLIENTS = 0x4012;
const OP_LED_GET = 0x401a;
const OP_LED_SET = 0x401b;
const LED_ON = { operation: "write", params: { enable: true } };
const ticket = () => mintGateTicket({ area: "led", jobId: 1 });

let fake: FakeDeco;
let t: ReturnType<typeof makeTempDb>;
let restoreLimits: () => void;
const sessions: DecoSession[] = [];

beforeAll(async () => {
  fake = await startFakeDeco();
});
afterAll(() => fake.stop());
beforeEach(() => {
  fake.set({ ...DEFAULT_BEHAVIOR });
  fake.resetStats();
  fake.resetState();
  t = makeTempDb();
  // Real sockets, so real time: shrink the waits instead of faking the clock.
  restoreLimits = overrideLimits({
    minRequestGapMs: 0,
    lockedPortProbeGapMs: 0,
    requestTimeoutMs: 2_000,
    appHoldsSessionBackoffMinMs: 60,
  });
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
afterEach(async () => {
  for (const s of sessions.splice(0)) await s.close();
  restoreLimits();
  t.cleanup();
});

function makeSession(over: { password?: string; singleLogin?: boolean } = {}) {
  const session = new DecoSession({
    singleLogin: over.singleLogin,
    db: t.db,
    config: { host: fake.host, email: fake.email, password: over.password ?? fake.password },
    discover: (host) => discover(host, { port: fake.tdpPort, timeoutMs: 1_000 }),
  });
  sessions.push(session);
  return session;
}

describe("session against the fake Deco", () => {
  it("discovers, logs in once, pins the key, checks the firmware and reuses the link", async () => {
    const session = makeSession();
    const reply = await session.read(OP_DEVICES);
    expect(reply.result).toEqual(loadFixtures().reads.get(OP_DEVICES));
    expect(session.status()).toMatchObject({
      state: "connected",
      readOnly: false,
      firmware: EXPECTED_FIRMWARE,
      pinnedFingerprint: fake.hostKeys.a.ecdsa,
    });
    await session.read(OP_CLIENTS);
    expect(fake.stats).toMatchObject({
      tdpRequests: 1,
      connections: 1,
      authAttempts: 1,
      logins: 1,
    });
    // ALLOC once, the firmware check, then our two reads (the first is not repeated).
    expect(fake.stats.requests).toEqual({ 1: 1, [OP_DEVICES]: 2, [OP_CLIENTS]: 1 });
  });

  it("serves a RouterPort read through the session", async () => {
    const port = createLivePort(makeSession());
    expect(await port.read("AUTO_LED_GET")).toEqual(loadFixtures().reads.get(OP_LED_GET));
  });

  it("a wrong password is one attempt, sets the persisted lock and is never tried again", async () => {
    const session = makeSession({ password: "wrong" });
    await expect(session.read(OP_DEVICES)).rejects.toBeInstanceOf(AuthRejectedError);
    expect(fake.stats).toMatchObject({ authAttempts: 1, authFailures: 1, connections: 1 });
    expect(loginLockRepo.get(t.db).locked).toBe(true);

    // The next request does not touch the network at all.
    await expect(session.read(OP_DEVICES)).rejects.toMatchObject({ state: "login_locked" });
    await expect(session.write(OP_LED_SET, LED_ON, ticket())).rejects.toMatchObject({
      state: "login_locked",
    });
    expect(fake.stats).toMatchObject({ authAttempts: 1, connections: 1, tdpRequests: 1 });

    // A new session on the same database (a restart) is locked too.
    const restarted = makeSession({ password: fake.password });
    await expect(restarted.read(OP_DEVICES)).rejects.toBeInstanceOf(SessionUnavailableError);
    expect(fake.stats.authAttempts).toBe(1);

    loginLockRepo.clear(t.db);
    await expect(restarted.read(OP_DEVICES)).resolves.toBeTruthy();
  });

  // Makes SQLite refuse one login_lock row, like a full disk: 1 is the lock, 2 the marker.
  const refuseRow = (id: number) =>
    t.db.$client.exec(
      `CREATE TRIGGER full BEFORE INSERT ON login_lock WHEN NEW.id = ${id} BEGIN SELECT RAISE(ABORT, 'disk full'); END`,
    );

  it("a lock that cannot be saved still blocks every later login, and a restart", async () => {
    refuseRow(1);
    const session = makeSession({ password: "wrong" });
    await expect(session.read(OP_DEVICES)).rejects.toBeInstanceOf(AuthRejectedError);
    for (let i = 0; i < 3; i++) {
      await expect(session.read(OP_DEVICES)).rejects.toMatchObject({ state: "login_locked" });
    }
    expect(session.status()).toMatchObject({
      state: "login_locked",
      lockReason: "the Deco rejected the login",
    });
    expect(fake.stats).toMatchObject({ authAttempts: 1, connections: 1 });

    // The attempt marker stayed, so a restart is locked without the latch.
    const reopened = t.reopen();
    t.db = reopened;
    await expect(makeSession().read(OP_DEVICES)).rejects.toMatchObject({ state: "login_locked" });
    expect(fake.stats.authAttempts).toBe(1);
  });

  it("a marker left by a stopped process locks the next start: no login is sent", async () => {
    loginLockRepo.beginAttempt(t.db, Date.now());
    t.db = t.reopen();
    const session = makeSession();
    expect(session.status().lockReason).toMatch(/stopped during a login/);
    await expect(session.read(OP_DEVICES)).rejects.toMatchObject({ state: "login_locked" });
    expect(fake.stats).toMatchObject({ connections: 0, authAttempts: 0, tdpRequests: 0 });
  });

  it("a successful login clears the marker: a restart logs in again", async () => {
    await makeSession().read(OP_DEVICES);
    t.db = t.reopen();
    expect(loginLockRepo.get(t.db).locked).toBe(false);
  });

  it("sends no password when the marker cannot be written", async () => {
    refuseRow(2);
    await expect(makeSession().read(OP_DEVICES)).rejects.toMatchObject({ state: "disconnected" });
    expect(fake.stats).toMatchObject({ connections: 0, authAttempts: 0 });
  });

  it("a hang-up after the password sets the lock too, with one attempt", async () => {
    fake.set({ closeAfterPassword: true });
    const session = makeSession();
    await expect(session.read(OP_DEVICES)).rejects.toBeInstanceOf(SshConnectError);
    expect(fake.stats.authAttempts).toBe(1);
    expect(loginLockRepo.get(t.db).locked).toBe(true);
    await expect(session.read(OP_DEVICES)).rejects.toMatchObject({ state: "login_locked" });
    expect(fake.stats.authAttempts).toBe(1);
  });

  it("a Deco that stalls after the password times out (credentials sent): locked, one attempt", async () => {
    restoreLimits();
    restoreLimits = overrideLimits({
      minRequestGapMs: 0,
      lockedPortProbeGapMs: 0,
      sshReadyTimeoutMs: 300,
    });
    fake.set({ stallAfterPassword: true });
    const session = makeSession();
    await expect(session.read(OP_DEVICES)).rejects.toBeInstanceOf(SshConnectError);
    expect(fake.stats.authAttempts).toBe(1);
    expect(loginLockRepo.get(t.db).locked).toBe(true);
  });

  it("probeReachable is a bare TCP connect: no SSH login, false while the port is shut", async () => {
    const session = makeSession();
    expect(await session.probeReachable()).toBe(true);
    expect(fake.stats).toMatchObject({ authAttempts: 0, logins: 0, channels: 0 });
    fake.set({ lockoutMs: 400, lockoutCloseAfterMs: 100 });
    await session.read(OP_DEVICES);
    await session.write(OP_LED_SET, LED_ON, ticket());
    await expect.poll(() => fake.openConnections()).toBe(0);
    expect(await session.probeReachable()).toBe(false);
    expect(fake.stats.authAttempts).toBe(1); // only the one real login
  });

  it("a refused connection (lockout window) is not a failed login: no lock, retry later", async () => {
    fake.set({ lockoutMs: 700, lockoutCloseAfterMs: 100 });
    const session = makeSession();
    await session.write(OP_LED_SET, LED_ON, ticket());
    await expect.poll(() => fake.openConnections()).toBe(0);
    await expect(session.read(OP_LED_GET)).rejects.toBeInstanceOf(SshConnectError);
    expect(fake.stats.refusedConnections).toBeGreaterThanOrEqual(1);
    expect(loginLockRepo.get(t.db).locked).toBe(false);
    await expect
      .poll(
        () =>
          session.read(OP_LED_GET).then(
            () => true,
            () => false,
          ),
        { timeout: 3_000 },
      )
      .toBe(true);
    expect(fake.stats.authFailures).toBe(0);
  });

  it("refuses a changed host key without sending the password, until it is accepted", async () => {
    settingsRepo.set(t.db, HOST_KEY_SETTING, fake.hostKeys.b.ecdsa, Date.now());
    const session = makeSession();
    await expect(session.read(OP_DEVICES)).rejects.toBeInstanceOf(HostKeyMismatchError);
    expect(fake.stats.authAttempts).toBe(0);
    expect(session.status()).toMatchObject({
      state: "host_key_changed",
      pinnedFingerprint: fake.hostKeys.b.ecdsa,
      seenFingerprint: fake.hostKeys.a.ecdsa,
    });
    await expect(session.read(OP_DEVICES)).rejects.toMatchObject({ state: "host_key_changed" });
    expect(fake.stats.connections).toBe(1);

    expect(() => session.acceptHostKey(fake.hostKeys.b.rsa)).toThrow();
    session.acceptHostKey(fake.hostKeys.a.ecdsa);
    await expect(session.read(OP_DEVICES)).resolves.toBeTruthy();
    expect(session.status().pinnedFingerprint).toBe(fake.hostKeys.a.ecdsa);
    expect(fake.stats.authAttempts).toBe(1);
  });

  it("a bye while connecting starts the app-holds-session back-off, with no knock", async () => {
    fake.set({ bye: { reason: 16, on: "alloc" } });
    const session = makeSession();
    await expect(session.read(OP_DEVICES)).rejects.toBeInstanceOf(DeviceByeError);
    expect(session.status().state).toBe("app_holds_session");
    expect(loginLockRepo.get(t.db).locked).toBe(false);
    await expect(session.read(OP_DEVICES)).rejects.toMatchObject({ state: "app_holds_session" });
    expect(fake.stats.connections).toBe(1);

    fake.set({ bye: undefined });
    // resume() ends only the panel's own release pause, not the app back-off.
    session.resume();
    await expect(session.read(OP_DEVICES)).rejects.toMatchObject({ state: "app_holds_session" });
    await sleep(100);
    await expect(session.read(OP_DEVICES)).resolves.toBeTruthy();
  });

  it("a bye right after the login (during the firmware check) also backs off", async () => {
    fake.set({ bye: { reason: 3, on: "request" } });
    const session = makeSession();
    await expect(session.read(OP_DEVICES)).rejects.toBeInstanceOf(DeviceByeError);
    expect(session.status().state).toBe("app_holds_session");
    await expect(session.read(OP_DEVICES)).rejects.toMatchObject({ state: "app_holds_session" });
    expect(fake.stats.connections).toBe(1);
  });

  it("a bye in the middle of a session backs off, and a system-reboot bye does not", async () => {
    const session = makeSession();
    await session.read(OP_DEVICES);
    fake.set({ bye: { reason: 16, on: "request" } });
    await expect(session.read(OP_CLIENTS)).rejects.toBeInstanceOf(DeviceByeError);
    expect(session.status().state).toBe("app_holds_session");

    await sleep(100);
    fake.set({ bye: undefined });
    await session.read(OP_DEVICES);
    fake.set({ bye: { reason: 4, on: "request" } });
    await expect(session.read(OP_CLIENTS)).rejects.toBeInstanceOf(DeviceByeError);
    expect(session.status().state).not.toBe("app_holds_session");
  });

  it("a bye while idle still backs off after the idle release, with no login meanwhile", async () => {
    restoreLimits();
    restoreLimits = overrideLimits({
      minRequestGapMs: 0,
      lockedPortProbeGapMs: 0,
      sessionIdleReleaseMs: 100,
      appHoldsSessionBackoffMinMs: 500,
    });
    const session = makeSession();
    await session.read(OP_DEVICES);
    // The Deco app logs in: bye "kicked out" on the open link, and a new login would be accepted.
    fake.appTakesSession(0);
    await sleep(200);
    expect(fake.openConnections()).toBe(0);
    const attempts = fake.stats.authAttempts;
    await expect(session.read(OP_DEVICES)).rejects.toMatchObject({ state: "app_holds_session" });
    expect(fake.stats.authAttempts).toBe(attempts);
    await sleep(500);
    await session.read(OP_DEVICES);
    expect(fake.stats.authAttempts).toBe(attempts + 1);
  });

  it("another firmware leaves reads working and refuses writes before anything is sent", async () => {
    fake.set({ firmware: "9.9.9 Build 1 Rel. 2" });
    const session = makeSession();
    await expect(session.read(OP_LED_GET)).resolves.toBeTruthy();
    expect(session.status()).toMatchObject({ readOnly: true, firmware: "9.9.9 Build 1 Rel. 2" });
    await expect(session.write(OP_LED_SET, LED_ON, ticket())).rejects.toBeInstanceOf(
      SessionRefusedError,
    );
    expect(fake.stats.requests[OP_LED_SET]).toBeUndefined();
    expect(fake.stats.writes).toBe(0);
  });

  it("a write on the verified firmware goes out, once, with the envelope", async () => {
    const session = makeSession();
    await session.write(OP_LED_SET, LED_ON, ticket());
    expect(fake.stats).toMatchObject({ writes: 1 });
    expect(fake.stats.requests[OP_LED_SET]).toBe(1);
    await expect(session.write(OP_LED_SET, {} as never, ticket())).rejects.toMatchObject({
      errorCode: 1,
    });
  });

  it("releases an idle session: the SSH connection closes, the next request logs in again", async () => {
    restoreLimits();
    restoreLimits = overrideLimits({
      minRequestGapMs: 0,
      lockedPortProbeGapMs: 0,
      sessionIdleReleaseMs: 250,
    });
    const session = makeSession();
    await session.read(OP_DEVICES);
    expect(fake.openConnections()).toBe(1);
    await expect.poll(() => fake.openConnections(), { timeout: 3_000 }).toBe(0);
    expect(session.status().state).toBe("disconnected");
    await session.read(OP_DEVICES);
    expect(fake.stats.logins).toBe(2);
  });

  it("'release for the app' closes the connection and stays away", async () => {
    const session = makeSession();
    await session.read(OP_DEVICES);
    await session.releaseForApp();
    await expect.poll(() => fake.openConnections()).toBe(0);
    await expect(session.read(OP_DEVICES)).rejects.toMatchObject({ state: "released_for_app" });
    expect(fake.stats.connections).toBe(1);
  });

  it("an unreachable Deco (no TDP answer) is not a failed login", async () => {
    fake.set({ tdpSilent: true });
    const session = new DecoSession({
      db: t.db,
      config: { host: fake.host, email: fake.email, password: fake.password },
      discover: (host) => discover(host, { port: fake.tdpPort, timeoutMs: 200, retryAfterMs: 100 }),
    });
    sessions.push(session);
    await expect(session.read(OP_DEVICES)).rejects.toMatchObject({ state: "unreachable" });
    expect(fake.stats.connections).toBe(0);
    expect(loginLockRepo.get(t.db).locked).toBe(false);
  });
});

describe("createRouter in fake mode", () => {
  it("wires the app's RouterPort to a running fake Deco", async () => {
    const router = await createRouter(parseEnv({ DECO_MODE: "fake" }), t.db);
    try {
      expect(await router.port.read("DEVICE_LIST_GET")).toEqual(
        loadFixtures().reads.get(OP_DEVICES),
      );
      expect(router.session.status()).toMatchObject({ state: "connected", readOnly: false });
      // A second start (the dev server restarting) is not blocked by the old fake key.
      const again = await createRouter(parseEnv({ DECO_MODE: "fake" }), t.db);
      try {
        await expect(again.port.read("DEVICE_LIST_GET")).resolves.toBeTruthy();
      } finally {
        await again.close();
      }
    } finally {
      await router.close();
    }
    // The real Deco's pin is not touched.
    expect(settingsRepo.get(t.db, HOST_KEY_SETTING)).toBeUndefined();
  });

  it("live mode builds from env and is unusable without it, without any network", async () => {
    const router = await createRouter(parseEnv({ DECO_MODE: "live" }), t.db);
    await expect(router.port.read("DEVICE_LIST_GET")).rejects.toMatchObject({
      state: "not_configured",
    });
    await router.close();
  });
});

describe("single-login sessions and dead links", () => {
  it("a dropped link reads as not connected, and a normal session logs in again", async () => {
    const session = makeSession();
    await session.read(OP_DEVICES);
    expect(session.status().state).toBe("connected");
    fake.dropConnections();
    await expect.poll(() => session.status().state).not.toBe("connected");
    await session.read(OP_DEVICES);
    expect(fake.stats.authAttempts).toBe(2);
  });

  it("singleLogin throws a typed error instead of logging in a second time", async () => {
    const session = makeSession({ singleLogin: true });
    await session.read(OP_DEVICES);
    fake.dropConnections();
    await expect.poll(() => session.status().state).not.toBe("connected");
    await expect(session.read(OP_DEVICES)).rejects.toBeInstanceOf(SingleLoginEndedError);
    expect(fake.stats.authAttempts).toBe(1);
  });

  it("singleLogin: a failed firmware check still counts as the one login", async () => {
    fake.set({ silentOpcodes: [OP_DEVICES] });
    const session = makeSession({ singleLogin: true });
    await expect(session.read(OP_CLIENTS)).rejects.toThrow();
    await expect(session.read(OP_CLIENTS)).rejects.toBeInstanceOf(SingleLoginEndedError);
    expect(fake.stats.authAttempts).toBe(1);
  });
});
