import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { makeTempDb } from "../db/testDb.ts";
import { limits } from "../limits.ts";
import { loginLockRepo } from "../repos/loginLockRepo.ts";
import { settingsRepo } from "../repos/settingsRepo.ts";
import { ENABLED_GUARDED, GUARDED } from "./denylist.ts";
import { EXPECTED_FIRMWARE, REGISTRY, type RegistryEntry } from "./registry.ts";
import { mintGateTicket } from "./ticket.ts";
import {
  DecoSession,
  RequestQueue,
  HOST_KEY_SETTING,
  SessionUnavailableError,
  type DecoLink,
  type SessionConfig,
} from "./session.ts";
import type { TdpInfo } from "./tdp.ts";
import {
  AssocRefusedError,
  AuthRejectedError,
  DeviceByeError,
  HostKeyMismatchError,
  RouterRejectedError,
  SshConnectError,
  type ConnectOptions,
} from "./transport.ts";

const EMAIL = "Me@Example.com";
const PASSWORD = "hunter2-secret";
const CONFIG: SessionConfig = { host: "192.0.2.1", email: EMAIL, password: PASSWORD };
const OP_CLIENTS = 0x4012;

const tdpInfo = (over: Partial<TdpInfo> = {}): TdpInfo => ({
  model: "M4R",
  role: "master",
  sshAccess: true,
  port: 20001,
  needAccountDigest: true,
  tpsBanner: false,
  raw: {},
  ...over,
});

function deviceList(versions: (string | undefined)[]) {
  return {
    error_code: 0,
    result: {
      device_list: versions.map((v, i) => ({
        role: i === 0 ? "master" : "slave",
        software_ver: v,
      })),
    },
  };
}

type StubLink = DecoLink & { failure: Error | undefined };
function stubLink(opts: { versions?: (string | undefined)[]; hostKey?: string } = {}) {
  const link = {
    hostKey: opts.hostKey ?? "SHA256:first",
    failure: undefined as Error | undefined,
    close: vi.fn(),
    request: vi.fn(async (opcode: number) =>
      opcode === 0x400f
        ? deviceList(opts.versions ?? [EXPECTED_FIRMWARE, EXPECTED_FIRMWARE])
        : { error_code: 0, result: { ok: true } },
    ),
  };
  return link as unknown as StubLink & typeof link;
}

let t: ReturnType<typeof makeTempDb>;
beforeEach(() => {
  t = makeTempDb();
});
afterEach(() => {
  vi.useRealTimers();
  t.cleanup();
});

function makeSession(
  connect: (o: ConnectOptions) => Promise<DecoLink>,
  over: { config?: SessionConfig; discover?: () => Promise<TdpInfo | null> } = {},
) {
  const discover = vi.fn(over.discover ?? (async () => tdpInfo()));
  const connectFn = vi.fn(connect);
  const session = new DecoSession({
    db: t.db,
    config: over.config ?? CONFIG,
    discover,
    connect: connectFn,
  });
  return { session, discover, connect: connectFn };
}

describe("login", () => {
  it("runs TDP first, then logs in with the digest username and the TDP port", async () => {
    const link = stubLink();
    const { session, discover, connect } = makeSession(async () => link);
    await session.read(OP_CLIENTS);
    expect(discover).toHaveBeenCalledWith("192.0.2.1");
    const opts = connect.mock.calls[0]![0];
    expect(opts).toMatchObject({
      host: "192.0.2.1",
      port: 20001,
      password: PASSWORD,
      tpsBanner: false,
    });
    expect(opts.username).toBe(createHash("sha1").update("me@example.com").digest("hex"));
    expect(session.status().state).toBe("connected");
  });

  it("sets the login lock after one rejected login and never tries a second time", async () => {
    const { session, discover, connect } = makeSession(async () => {
      throw new AuthRejectedError("rejected");
    });
    await expect(session.read(OP_CLIENTS)).rejects.toBeInstanceOf(AuthRejectedError);
    expect(loginLockRepo.get(t.db).locked).toBe(true);
    for (let i = 0; i < 3; i++) {
      await expect(session.read(OP_CLIENTS)).rejects.toMatchObject({ state: "login_locked" });
    }
    expect(connect).toHaveBeenCalledTimes(1);
    expect(discover).toHaveBeenCalledTimes(1);
    expect(session.status()).toMatchObject({ state: "login_locked" });
  });

  it("does not log in at all while a login lock exists (survives a restart)", async () => {
    loginLockRepo.set(t.db, "earlier failure", 1);
    const { session, discover, connect } = makeSession(async () => stubLink());
    await expect(session.read(OP_CLIENTS)).rejects.toBeInstanceOf(SessionUnavailableError);
    expect(discover).not.toHaveBeenCalled();
    expect(connect).not.toHaveBeenCalled();
  });

  it("locks when the connection broke after the password went out, but not before", async () => {
    const early = makeSession(async () => {
      throw new SshConnectError("ECONNREFUSED", false);
    });
    await expect(early.session.read(OP_CLIENTS)).rejects.toBeInstanceOf(SshConnectError);
    expect(loginLockRepo.get(t.db).locked).toBe(false);

    const late = makeSession(async () => {
      throw new SshConnectError("reset", true);
    });
    await expect(late.session.read(OP_CLIENTS)).rejects.toBeInstanceOf(SshConnectError);
    expect(loginLockRepo.get(t.db).locked).toBe(true);
    expect(late.connect).toHaveBeenCalledTimes(1);
  });

  it("does not connect when the Deco is unreachable, TLS-only or not configured", async () => {
    const down = makeSession(async () => stubLink(), { discover: async () => null });
    await expect(down.session.read(OP_CLIENTS)).rejects.toMatchObject({ state: "unreachable" });
    expect(down.connect).not.toHaveBeenCalled();
    expect(down.session.status().state).toBe("unreachable");

    const tls = makeSession(async () => stubLink(), {
      discover: async () => tdpInfo({ sshAccess: false }),
    });
    await expect(tls.session.read(OP_CLIENTS)).rejects.toMatchObject({ state: "tls_only" });
    expect(tls.connect).not.toHaveBeenCalled();

    const none = makeSession(async () => stubLink(), { config: { host: "192.0.2.1" } });
    await expect(none.session.read(OP_CLIENTS)).rejects.toMatchObject({
      state: "not_configured",
    });
    expect(none.discover).not.toHaveBeenCalled();
  });

  it("keeps the email and password out of the status", async () => {
    const { session } = makeSession(async () => stubLink());
    await session.read(OP_CLIENTS);
    const text = JSON.stringify(session.status());
    expect(text).not.toContain(PASSWORD);
    expect(text.toLowerCase()).not.toContain("example.com");
  });
});

describe("host key", () => {
  it("pins the key on first use and passes the pin on the next login", async () => {
    vi.useFakeTimers();
    const { session, connect } = makeSession(async () => stubLink({ hostKey: "SHA256:first" }));
    await session.read(OP_CLIENTS);
    expect(connect.mock.calls[0]![0].pinnedHostKey).toBeNull();
    expect(settingsRepo.get(t.db, HOST_KEY_SETTING)).toBe("SHA256:first");
    await session.releaseForApp();
    session.resume();
    vi.advanceTimersByTime(limits.lockedPortProbeGapMs + 1);
    await session.read(OP_CLIENTS);
    expect(connect.mock.calls[1]![0].pinnedHostKey).toBe("SHA256:first");
  });

  it("refuses a changed key until acceptHostKey(fingerprint), without sending the password again", async () => {
    vi.useFakeTimers();
    settingsRepo.set(t.db, HOST_KEY_SETTING, "SHA256:old", 1);
    let accept = false;
    const { session, connect } = makeSession(async (o) => {
      if (!accept) throw new HostKeyMismatchError(o.pinnedHostKey ?? "", "SHA256:new");
      return stubLink({ hostKey: "SHA256:new" });
    });
    await expect(session.read(OP_CLIENTS)).rejects.toBeInstanceOf(HostKeyMismatchError);
    expect(session.status()).toMatchObject({
      state: "host_key_changed",
      pinnedFingerprint: "SHA256:old",
      seenFingerprint: "SHA256:new",
    });
    expect(loginLockRepo.get(t.db).locked).toBe(false);
    await expect(session.read(OP_CLIENTS)).rejects.toMatchObject({ state: "host_key_changed" });
    expect(connect).toHaveBeenCalledTimes(1);

    // the wrong fingerprint (or none) accepts nothing
    expect(() => session.acceptHostKey("SHA256:other")).toThrow(/not the host key/);
    expect(() => (session.acceptHostKey as () => void)()).toThrow();
    expect(settingsRepo.get(t.db, HOST_KEY_SETTING)).toBe("SHA256:old");

    session.acceptHostKey("SHA256:new");
    expect(settingsRepo.get(t.db, HOST_KEY_SETTING)).toBe("SHA256:new");
    expect(session.status().seenFingerprint).toBeNull();
    accept = true;
    vi.advanceTimersByTime(limits.lockedPortProbeGapMs + 1);
    await session.read(OP_CLIENTS);
    expect(connect.mock.calls[1]![0].pinnedHostKey).toBe("SHA256:new");
    expect(() => session.acceptHostKey("SHA256:new")).toThrow();
  });
});

describe("firmware check", () => {
  it("stays writable on the expected firmware", async () => {
    const { session } = makeSession(async () => stubLink());
    await session.read(OP_CLIENTS);
    expect(session.status()).toMatchObject({ readOnly: false, firmware: EXPECTED_FIRMWARE });
  });

  it("goes read-only when the master or any unit reports another firmware", async () => {
    const master = makeSession(async () =>
      stubLink({ versions: ["1.9.0 Build 1 Rel. 2", EXPECTED_FIRMWARE] }),
    );
    await master.session.read(OP_CLIENTS);
    expect(master.session.status()).toMatchObject({
      readOnly: true,
      firmware: "1.9.0 Build 1 Rel. 2",
    });

    const slave = makeSession(async () =>
      stubLink({ versions: [EXPECTED_FIRMWARE, "1.9.0 Build 1 Rel. 2"] }),
    );
    await slave.session.read(OP_CLIENTS);
    expect(slave.session.status().readOnly).toBe(true);
  });

  it("goes read-only when the version cannot be read", async () => {
    const { session } = makeSession(async () => stubLink({ versions: [undefined] }));
    await session.read(OP_CLIENTS);
    expect(session.status().readOnly).toBe(true);
  });
});

describe("idle release, release for the app, app back-off", () => {
  it("releases the session after the idle time and logs in again on demand", async () => {
    vi.useFakeTimers();
    const links: ReturnType<typeof stubLink>[] = [];
    const { session, connect } = makeSession(async () => {
      const l = stubLink();
      links.push(l);
      return l;
    });
    await session.read(OP_CLIENTS);
    await vi.advanceTimersByTimeAsync(limits.sessionIdleReleaseMs - 1000);
    expect(links[0]!.close).not.toHaveBeenCalled();
    await session.read(OP_CLIENTS); // activity restarts the idle clock
    await vi.advanceTimersByTimeAsync(limits.sessionIdleReleaseMs - 1000);
    expect(links[0]!.close).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2000);
    expect(links[0]!.close).toHaveBeenCalledTimes(1);
    expect(session.status().state).toBe("disconnected");
    await session.read(OP_CLIENTS);
    expect(connect).toHaveBeenCalledTimes(2);
    expect(links).toHaveLength(2);
  });

  it("releaseForApp() drops the link and refuses logins for the pause, then resumes", async () => {
    vi.useFakeTimers();
    const link = stubLink();
    const { session, connect } = makeSession(async () => link);
    await session.read(OP_CLIENTS);
    await session.releaseForApp();
    expect(link.close).toHaveBeenCalledTimes(1);
    expect(session.status()).toMatchObject({
      state: "released_for_app",
      retryAt: Date.now() + limits.releaseForAppPauseMs,
    });
    await expect(session.read(OP_CLIENTS)).rejects.toMatchObject({ state: "released_for_app" });
    expect(connect).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(limits.releaseForAppPauseMs + 1);
    await session.read(OP_CLIENTS);
    expect(connect).toHaveBeenCalledTimes(2);
  });

  it("backs off when the Deco says the app kicked us out, doubling on a repeat", async () => {
    vi.useFakeTimers();
    const links: ReturnType<typeof stubLink>[] = [];
    const { session, connect } = makeSession(async () => {
      const l = stubLink();
      links.push(l);
      return l;
    });
    await session.read(OP_CLIENTS);
    // the Deco ends the idle session: bye "kicked out"
    links[0]!.failure = new DeviceByeError(16);
    await expect(session.read(OP_CLIENTS)).rejects.toMatchObject({ state: "app_holds_session" });
    expect(connect).toHaveBeenCalledTimes(1);
    expect(session.status().retryAt).toBe(Date.now() + limits.appHoldsSessionBackoffMinMs);

    // after the pause we log in again, and the Deco kicks us out again before
    // any request succeeded: the pause doubles
    vi.advanceTimersByTime(limits.appHoldsSessionBackoffMinMs + 1);
    const original = stubLink().request.getMockImplementation()!;
    connect.mockImplementationOnce(async () => {
      const l = stubLink();
      l.request.mockImplementation(async (op: number) => {
        if (op === OP_CLIENTS) {
          l.failure = new DeviceByeError(3);
          throw l.failure;
        }
        return original(op);
      });
      links.push(l);
      return l;
    });
    await expect(session.read(OP_CLIENTS)).rejects.toBeInstanceOf(DeviceByeError);
    expect(connect).toHaveBeenCalledTimes(2);
    expect(session.status().retryAt).toBe(Date.now() + limits.appHoldsSessionBackoffMinMs * 2);

    // a successful request after the pause clears the back-off
    vi.advanceTimersByTime(limits.appHoldsSessionBackoffMinMs * 2 + 1);
    await session.read(OP_CLIENTS);
    expect(session.status().state).toBe("connected");
  });

  it("keeps the session after a router-level error, and drops it after a dead channel", async () => {
    vi.useFakeTimers();
    const link = stubLink();
    const { session, connect } = makeSession(async () => link);
    await session.read(OP_CLIENTS);
    link.request.mockImplementationOnce(async () => {
      throw new RouterRejectedError(OP_CLIENTS, 1, "invalid args");
    });
    await expect(session.read(OP_CLIENTS)).rejects.toBeInstanceOf(RouterRejectedError);
    expect(link.close).not.toHaveBeenCalled();
    link.failure = new Error("closed");
    vi.advanceTimersByTime(limits.lockedPortProbeGapMs + 1);
    await session.read(OP_CLIENTS); // dead link dropped, new login
    expect(link.close).toHaveBeenCalledTimes(1);
    expect(connect).toHaveBeenCalledTimes(2);
  });
});

describe("serialization", () => {
  it("runs concurrent requests one at a time over one login", async () => {
    let inFlight = 0;
    let max = 0;
    const link = stubLink();
    const original = link.request.getMockImplementation()!;
    link.request.mockImplementation(async (op: number) => {
      inFlight++;
      max = Math.max(max, inFlight);
      await new Promise((r) => setTimeout(r, 5));
      inFlight--;
      return original(op);
    });
    const { session, connect } = makeSession(async () => link);
    await Promise.all([1, 2, 3, 4].map(() => session.read(OP_CLIENTS)));
    expect(max).toBe(1);
    expect(connect).toHaveBeenCalledTimes(1);
  });
});

const OP_LED_SET = 0x401b;
const OP_WIRELESS_SET = 0x4008;
const WRITE_BODY = { operation: "write", params: { enable: false } };
const ticket = () => mintGateTicket({ area: "led", jobId: 1 });

describe("existingLinkOnly", () => {
  const OP_LED_GET = 0x401a;
  it("never connects or logs in; uses the live link when there is one", async () => {
    const link = stubLink();
    const connect = vi.fn(async () => link);
    const { session } = makeSession(connect);
    await expect(session.read(OP_LED_GET, { existingLinkOnly: true })).rejects.toMatchObject({
      state: "disconnected",
    });
    await expect(
      session.write(OP_LED_SET, WRITE_BODY, ticket(), { existingLinkOnly: true }),
    ).rejects.toBeInstanceOf(SessionUnavailableError);
    expect(connect).not.toHaveBeenCalled();
    await session.read(OP_LED_GET); // logs in normally
    await expect(session.read(OP_LED_GET, { existingLinkOnly: true })).resolves.toBeTruthy();
    expect(connect).toHaveBeenCalledTimes(1);
  });
});

describe("read-only until the firmware is verified", () => {
  it("is read-only before any connection, and the first write on a mismatched firmware sends nothing", async () => {
    const link = stubLink({ versions: ["1.9.0 Build 1 Rel. 2"] });
    const { session } = makeSession(async () => link);
    expect(session.status().readOnly).toBe(true);
    await expect(session.write(OP_LED_SET, WRITE_BODY, ticket())).rejects.toMatchObject({
      reason: "read_only",
    });
    // the link came up and read the device list, and that is all it sent
    expect(link.request.mock.calls.map((c) => c[0])).toEqual([0x400f]);
    expect(session.status().readOnly).toBe(true);
  });

  it("allows the write once this link's firmware is verified, and re-arms when the link drops", async () => {
    vi.useFakeTimers();
    const link = stubLink();
    const { session } = makeSession(async () => link);
    await session.write(OP_LED_SET, WRITE_BODY, ticket());
    expect(link.request).toHaveBeenLastCalledWith(OP_LED_SET, WRITE_BODY);
    expect(session.status().readOnly).toBe(false);
    await session.releaseForApp();
    expect(session.status().readOnly).toBe(true); // unverified again
    await vi.advanceTimersByTimeAsync(limits.sessionIdleReleaseMs);
  });

  it("stays read-only and sends nothing when the firmware read itself fails", async () => {
    const link = stubLink();
    link.request.mockRejectedValue(new Error("boom"));
    const { session } = makeSession(async () => link);
    await expect(session.write(OP_LED_SET, WRITE_BODY, ticket())).rejects.toThrow("boom");
    expect(link.request.mock.calls.map((c) => c[0])).toEqual([0x400f]);
    expect(link.close).toHaveBeenCalled();
    expect(session.status().readOnly).toBe(true);
  });
});

describe("reconnect floor", () => {
  it("refuses another attempt until lockedPortProbeGapMs after a failed one", async () => {
    vi.useFakeTimers();
    let fail = true;
    const { session, discover, connect } = makeSession(async () => {
      if (fail) throw new SshConnectError("ECONNREFUSED", false);
      return stubLink();
    });
    await expect(session.read(OP_CLIENTS)).rejects.toBeInstanceOf(SshConnectError);
    await vi.advanceTimersByTimeAsync(limits.lockedPortProbeGapMs - 1);
    await expect(session.read(OP_CLIENTS)).rejects.toMatchObject({ state: "reconnect_wait" });
    expect(discover).toHaveBeenCalledTimes(1);
    expect(connect).toHaveBeenCalledTimes(1);
    fail = false;
    await vi.advanceTimersByTimeAsync(2);
    await session.read(OP_CLIENTS);
    expect(connect).toHaveBeenCalledTimes(2);
  });

  it("counts a successful attempt, and a failed firmware check", async () => {
    vi.useFakeTimers();
    const link = stubLink();
    const { session, connect } = makeSession(async () => link);
    await session.read(OP_CLIENTS);
    await session.releaseForApp();
    session.resume();
    await expect(session.read(OP_CLIENTS)).rejects.toMatchObject({ state: "reconnect_wait" });
    expect(connect).toHaveBeenCalledTimes(1);

    const bad = stubLink();
    bad.request.mockRejectedValue(new Error("no answer"));
    const second = makeSession(async () => bad);
    await expect(second.session.read(OP_CLIENTS)).rejects.toThrow("no answer");
    await expect(second.session.read(OP_CLIENTS)).rejects.toMatchObject({
      state: "reconnect_wait",
    });
    expect(second.connect).toHaveBeenCalledTimes(1);
  });
});

describe("session API", () => {
  it("only sends registry opcodes of the right kind, and writes only with a gate ticket", async () => {
    const { session, discover, connect } = makeSession(async () => stubLink());
    await expect(session.read(0x4015)).rejects.toMatchObject({ reason: "not_in_registry" });
    await expect(session.read(0x401d)).rejects.toMatchObject({ reason: "not_in_registry" }); // FW_UPDATE
    await expect(session.read(OP_LED_SET)).rejects.toMatchObject({ reason: "wrong_kind" });
    await expect(session.write(OP_CLIENTS, WRITE_BODY, ticket())).rejects.toMatchObject({
      reason: "wrong_kind",
    });
    await expect(session.write(0x401d, WRITE_BODY, ticket())).rejects.toMatchObject({
      reason: "not_in_registry",
    });
    for (const forged of [undefined, {}, { area: "led", jobId: 1 }]) {
      await expect(session.write(OP_LED_SET, WRITE_BODY, forged as never)).rejects.toMatchObject({
        reason: "no_gate_ticket",
      });
    }
    // a guarded write that is not enabled is refused even with the right ticket (a temporary registry entry,
    // because no real write is guarded-and-not-enabled since WIRELESS_SET was enabled)
    const opcode = [...GUARDED.keys()].find(
      (op) => !ENABLED_GUARDED.has(op) && !REGISTRY.some((e) => e.opcode === op),
    )!;
    expect(opcode).toBeDefined();
    const temp: RegistryEntry = {
      name: "TEST_GUARDED_WRITE",
      opcode,
      kind: "write",
      grade: "m4-verified",
      guarded: true,
      area: "led",
    };
    (REGISTRY as RegistryEntry[]).push(temp);
    try {
      await expect(session.write(opcode, WRITE_BODY, ticket())).rejects.toMatchObject({
        reason: "guarded",
      });
    } finally {
      (REGISTRY as RegistryEntry[]).splice(REGISTRY.indexOf(temp), 1);
    }
    // a ticket for another write area is refused before anything else
    await expect(session.write(OP_WIRELESS_SET, WRITE_BODY, ticket())).rejects.toMatchObject({
      reason: "wrong_area",
    });
    expect(discover).not.toHaveBeenCalled();
    expect(connect).not.toHaveBeenCalled();
  });
});

describe("the app takes the session during login", () => {
  it.each([
    ["a bye while allocating", () => new DeviceByeError(16)],
    ["a client-limit bye", () => new DeviceByeError(3)],
    ["an association refusal", () => new AssocRefusedError()],
  ])("%s starts the back-off, with no login lock", async (_name, makeError) => {
    vi.useFakeTimers();
    const { session, connect } = makeSession(async () => {
      throw makeError();
    });
    await expect(session.read(OP_CLIENTS)).rejects.toBeTruthy();
    expect(loginLockRepo.get(t.db).locked).toBe(false);
    expect(session.status()).toMatchObject({
      state: "app_holds_session",
      retryAt: Date.now() + limits.appHoldsSessionBackoffMinMs,
    });
    await expect(session.read(OP_CLIENTS)).rejects.toMatchObject({ state: "app_holds_session" });
    expect(connect).toHaveBeenCalledTimes(1);
  });

  it("does not back off for a bye that is not the app (system reboot)", async () => {
    const { session } = makeSession(async () => {
      throw new DeviceByeError(4);
    });
    await expect(session.read(OP_CLIENTS)).rejects.toBeInstanceOf(DeviceByeError);
    expect(session.status().state).not.toBe("app_holds_session");
  });
});

describe("RequestQueue", () => {
  it("goes on after a task that throws before returning a promise", async () => {
    const queue = new RequestQueue();
    const boom = () => {
      throw new Error("boom");
    };
    const first = queue.serial(boom, { rank: 1 });
    const screen = queue.serial(async () => "screen", { rank: 1 });
    const other = queue.serial(boom);
    const last = queue.serial(async () => "write path");
    await expect(first).rejects.toThrow("boom");
    await expect(other).rejects.toThrow("boom");
    expect(await screen).toBe("screen");
    expect(await last).toBe("write path");
  });
});
