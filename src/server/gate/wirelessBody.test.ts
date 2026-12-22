import { describe, expect, it } from "vite-plus/test";
import { makeTempDb } from "../db/testDb.ts";
import { loadFixtures } from "../deco/fake/fixtures.ts";
import { getEntry } from "../deco/registry.ts";
import type { RouterPort } from "../deco/port.ts";
import { createGate, type WriteSpec } from "./jobs.ts";
import { createLockout } from "./lockout.ts";
import { GateRefusedError } from "./policy.ts";
import { overrideLimits } from "../testing/limits.ts";
import { leafPaths, mismatches } from "./verify.ts";
import {
  WIRELESS_SHAPE_GRADES,
  checkWirelessState,
  wirelessUndoParams,
  classifyWirelessParams,
} from "./wirelessBody.ts";

const b64 = (s: string) => Buffer.from(s).toString("base64");
const both = (net: string, obj: unknown) => ({ band2_4: { [net]: obj }, band5_1: { [net]: obj } });
const host = (over: Record<string, unknown> = {}) => ({
  enable: true,
  ssid: b64("Home"),
  password: b64("password-1"),
  encryption_mode: "wpa2",
  enable_hide_ssid: false,
  ...over,
});

describe("classifyWirelessParams", () => {
  it.each([
    ["guest on", both("guest", { enable: true })],
    ["guest ssid", both("guest", { ssid: b64("Guests") })],
    ["guest open", both("guest", { encryption_mode: "none", password: "" })],
    ["guest duration", both("guest", { access_duration: 3600 })],
  ])("%s is a normal guest partial", (_n, params) => {
    expect(classifyWirelessParams(params)).toMatchObject({ kind: "guest" });
  });

  it("a body with a host key is the guarded main network", () => {
    expect(classifyWirelessParams(both("host", host()))).toEqual({ kind: "main" });
    // one band only (a Band toggle) is fine for one band off
    expect(classifyWirelessParams({ band2_4: { host: host({ enable: false }) } })).toEqual({
      kind: "main",
    });
  });

  it.each([
    [
      "the whole object",
      {
        ...both("guest", { enable: true }),
        band2_4: { guest: { enable: true }, radio: { channel: "0" } },
      },
    ],
    ["radio", both("radio", { channel: "1" })],
    ["backhaul", both("backhaul", { channel: 1 })],
    ["iot", both("iot", { enable: true })],
    [
      "guest and host together",
      { band2_4: { guest: { enable: true } }, band5_1: { host: host() } },
    ],
    [
      "guest and host in one band",
      { band2_4: { guest: { enable: true }, host: host() }, band5_1: { guest: { enable: true } } },
    ],
    ["guest on one band only", { band2_4: { guest: { enable: true } } }],
    [
      "guest bands that differ",
      { band2_4: { guest: { enable: true } }, band5_1: { guest: { enable: false } } },
    ],
    ["a guest key outside the list", both("guest", { bandwidth_limit: { enable: true } })],
    ["a string duration", both("guest", { access_duration: "3600" })],
    ["an odd duration", both("guest", { access_duration: 5 })],
    ["an empty guest", both("guest", {})],
    ["host missing a key", both("host", { enable: true, ssid: b64("x") })],
    ["main security none", both("host", host({ encryption_mode: "none" }))],
    ["both bands off", both("host", host({ enable: false }))],
    [
      "bands that disagree on the name",
      { band2_4: { host: host() }, band5_1: { host: host({ ssid: b64("Other") }) } },
    ],
    ["an unknown top-level key", { ...both("guest", { enable: true }), config_version: 1 }],
    ["an empty body", {}],
    ["not an object", [1]],
  ])("refuses %s", (_n, params) => {
    expect(classifyWirelessParams(params).kind).toBe("refused");
  });
});

// 0x4008 is enabled here only for the test, through the gate's test hook.

const sent: string[] = [];
const port: RouterPort = {
  read: async () => ({}),
  write: async (n) => void sent.push(n),
};
const submit = (
  params: Record<string, unknown>,
  confirm?: string,
  over: { allowUnverified?: boolean; restoreWrite?: string } = {},
) => {
  const t = makeTempDb();
  try {
    const gate = createGate({
      db: t.db,
      port,
      mode: "fake",
      session: {
        status: () => ({ readOnly: false, firmware: null }) as never,
        probeReachable: async () => true,
      },
      lockout: createLockout(),
      enabledAreas: ["wifi"],
      allowUnverified: over.allowUnverified ?? true,
      enabledGuarded: new Set([0x4008]),
    });
    const spec: WriteSpec = {
      area: "wifi",
      write: "WIRELESS_SET",
      read: "WIRELESS_GET",
      body: { operation: "set", params },
      paths: leafPaths(params),
      confirm,
      restoreWrite: over.restoreWrite,
    };
    gate.submit(spec).finished.catch(() => undefined);
    return "queued";
  } catch (err) {
    if (err instanceof GateRefusedError) return err.reason;
    throw err;
  } finally {
    // the queued job runs against the stub port; the db outlives it only briefly
    setTimeout(() => t.cleanup(), 50);
  }
};

describe("the gate sorts WIRELESS_SET bodies", () => {
  it("queues a guest partial without a word", () => {
    expect(submit(both("guest", { enable: true }))).toBe("queued");
  });
  it("refuses host keys without the word, and with a wrong one", () => {
    expect(submit(both("host", host()))).toBe("unconfirmed");
    expect(submit(both("host", host()), "yes")).toBe("unconfirmed");
    expect(submit(both("host", host()), "wifi")).toBe("queued");
  });
  it("refuses radio, backhaul, iot, mixed and both-off bodies even with the word", () => {
    for (const params of [
      both("radio", { channel: "1" }),
      both("backhaul", { channel: 1 }),
      both("iot", { enable: true }),
      { band2_4: { guest: { enable: true } }, band5_1: { host: host() } },
      both("host", host({ enable: false })),
    ]) {
      expect(submit(params, "wifi")).toBe("bad_spec");
    }
    expect(sent).toEqual([]);
  });
});

describe("value checks", () => {
  it.each([
    ["a guest name that is not base64", both("guest", { ssid: "Guests!" })],
    ["a guest name over 32 bytes", both("guest", { ssid: b64("x".repeat(33)) })],
    [
      "a secured guest with a short password",
      both("guest", { encryption_mode: "wpa2", password: b64("short") }),
    ],
    [
      "a guest password in clear text",
      both("guest", { encryption_mode: "wpa2", password: "not base64!" }),
    ],
    [
      "an open guest with a password",
      both("guest", { encryption_mode: "none", password: b64("password-1") }),
    ],
    ["a security change without a password", both("guest", { encryption_mode: "wpa2" })],
    ["an empty password without the open mode", both("guest", { password: "" })],
    ["a main name with a control character", both("host", host({ ssid: b64("a\nb") }))],
    ["a main name that is not base64", both("host", host({ ssid: "Home" }))],
    ["a main password under 8", both("host", host({ password: b64("short") }))],
    ["a main password with non-ASCII", both("host", host({ password: b64("pässword-1") }))],
  ])("refuses %s", (_n, params) => {
    expect(classifyWirelessParams(params).kind).toBe("refused");
  });
});

// The fixture with real credentials: 2.4 GHz off, 5 GHz on, open guest.
const SNAP = structuredClone(loadFixtures().reads.get(0x4009)) as any;
SNAP.band2_4.host = host({ enable: false });
SNAP.band5_1.host = host();
const tweak = (fn: (s: any) => void) => {
  const s = structuredClone(SNAP);
  fn(s);
  return s;
};
const BOTH_ON = tweak((s) => (s.band2_4.host.enable = true));

// Some Decos read the limit's speeds back as strings; the undo must still be a body the gate takes.
it("puts a guest limit back with whole numbers when the Deco reads strings", () => {
  const snap = structuredClone(SNAP);
  for (const b of ["band2_4", "band5_1"]) {
    snap[b].guest.bandwidth_limit = {
      enable: false,
      downstream_bandwidth: "102400",
      upstream_bandwidth: "-1",
    };
  }
  const sent = Object.fromEntries(
    ["band2_4", "band5_1"].map((b) => [
      b,
      {
        guest: Object.fromEntries(
          ["ssid", "password", "enable", "encryption_mode", "vlan_id", "bandwidth_limit"].map(
            (k) => [k, snap[b].guest[k]],
          ),
        ),
      },
    ]),
  );
  const undo = wirelessUndoParams(sent, snap);
  expect(undo).toMatchObject({
    band5_1: { guest: { bandwidth_limit: { downstream_bandwidth: 102400 } } },
  });
  expect(classifyWirelessParams(undo)).toEqual({ kind: "guest", shapes: ["guest-limit"] });
});

describe("checkWirelessState", () => {
  it("refuses a one-band off body when the other band is off", () => {
    const r = checkWirelessState({ band5_1: { host: host({ enable: false }) } }, SNAP);
    expect(r).toMatchObject({ ok: false, why: expect.stringMatching(/both bands/) });
  });
  it("allows a band change alone, and says its shape", () => {
    expect(checkWirelessState({ band2_4: { host: host({ enable: true }) } }, SNAP)).toEqual({
      ok: true,
      shapes: ["band"],
    });
  });
  it("refuses a name change while a band is off, and bands that would differ", () => {
    expect(
      checkWirelessState(
        {
          band2_4: { host: host({ enable: false, ssid: b64("New") }) },
          band5_1: { host: host({ ssid: b64("New") }) },
        },
        SNAP,
      ),
    ).toMatchObject({ ok: false, why: expect.stringMatching(/band is off/) });
    expect(
      checkWirelessState({ band2_4: { host: host({ ssid: b64("New") }) } }, BOTH_ON),
    ).toMatchObject({ ok: false, why: expect.stringMatching(/differ/) });
  });
  it("names the shapes a main change really makes", () => {
    const body = both("host", host({ ssid: b64("New"), enable_hide_ssid: true }));
    const snap = tweak((s) => {
      for (const b of ["band2_4", "band5_1"]) {
        s[b].host.enable = true;
        s[b].host.ssid = b64("Old");
        s[b].host.password = b64("password-1");
      }
    });
    expect(checkWirelessState(body, snap)).toEqual({
      ok: true,
      shapes: ["main-text", "main-hide"],
    });
  });
  it("refuses a guest password while the Guest Network is open", () => {
    expect(checkWirelessState(both("guest", { password: b64("password-1") }), SNAP)).toMatchObject({
      ok: false,
      why: expect.stringMatching(/open/),
    });
    expect(
      checkWirelessState(
        both("guest", { encryption_mode: "wpa2", password: b64("password-1") }),
        SNAP,
      ),
    ).toEqual({ ok: true, shapes: ["guest-text"] });
  });
});

describe("the gate checks WIRELESS_SET against the Deco's state", () => {
  it("refuses a one-band off body with no expectedPaths when the other band is off", async () => {
    const t = makeTempDb();
    const reads = loadFixtures().reads;
    const sent: string[] = [];
    const gate = createGate({
      db: t.db,
      port: {
        read: async (n) => structuredClone(reads.get(getEntry(n)!.opcode)),
        write: async (n) => void sent.push(n),
      },
      mode: "fake",
      session: {
        status: () => ({ readOnly: false, firmware: null }) as never,
        probeReachable: async () => true,
      },
      lockout: createLockout(),
      enabledAreas: ["wifi"],
      allowUnverified: true,
      enabledGuarded: new Set([0x4008]),
    });
    const params = { band5_1: { host: host({ enable: false }) } };
    const job = await gate.submit({
      area: "wifi",
      write: "WIRELESS_SET",
      read: "WIRELESS_GET",
      body: { operation: "set", params },
      paths: leafPaths(params),
      confirm: "wifi",
    }).finished;
    t.cleanup();
    expect(job.state).toBe("failed");
    expect(job.error).toMatch(/both bands/);
    expect(sent).toEqual([]);
  });
});

describe("the read-back of a disruptive Wi-Fi write", () => {
  // The Deco can still report the old value right after a main-network change.
  async function runWith(appliesOnRead: number) {
    const t = makeTempDb();
    const restore = overrideLimits({
      minRequestGapMs: 0,
      lockedPortProbeGapMs: 5,
      postWriteLockoutMs: 200,
      wifiReadbackSettleMs: 20,
    });
    const state = structuredClone(loadFixtures().reads.get(0x4009)) as any;
    for (const b of ["band2_4", "band5_1"]) {
      state[b].host.enable = true;
      state[b].host.ssid = b64("Home");
      state[b].host.password = b64("password-1");
    }
    let wrote = false;
    let readsAfter = 0;
    const gate = createGate({
      db: t.db,
      port: {
        read: async () => {
          const v = structuredClone(state);
          if (wrote && ++readsAfter >= appliesOnRead) {
            for (const b of ["band2_4", "band5_1"]) v[b].host.enable_hide_ssid = true;
          }
          return v;
        },
        write: async () => void (wrote = true),
      },
      mode: "fake",
      session: {
        status: () => ({ readOnly: false, firmware: null }) as never,
        probeReachable: async () => true,
      },
      lockout: createLockout(),
      enabledAreas: ["wifi"],
      allowUnverified: true,
      enabledGuarded: new Set([0x4008]),
    });
    const hostBody = { ...state.band2_4.host, enable_hide_ssid: true };
    const params = both("host", {
      enable: hostBody.enable,
      ssid: hostBody.ssid,
      password: hostBody.password,
      encryption_mode: hostBody.encryption_mode,
      enable_hide_ssid: true,
    });
    try {
      const job = await gate.submit({
        area: "wifi",
        write: "WIRELESS_SET",
        read: "WIRELESS_GET",
        body: { operation: "set", params },
        paths: leafPaths(params),
        confirm: "wifi",
      }).finished;
      return { job, readsAfter };
    } finally {
      restore();
      t.cleanup();
    }
  }

  it("reads once more after a settle delay when the first read-back still shows the old value", async () => {
    const r = await runWith(2);
    expect(r.job.state, r.job.error ?? undefined).toBe("done");
  });

  it("fails and stops writes when the value never shows up", async () => {
    const r = await runWith(99);
    expect(r.job.state).toBe("failed");
  });
});

describe("per-shape grades", () => {
  it("no shape is m4-verified yet", () => {
    expect(WIRELESS_SHAPE_GRADES["main-security"]).not.toBe("m4-verified");
    expect(WIRELESS_SHAPE_GRADES["guest-text"]).toBe("m4-verified");
  });

  it("a shape below m4-verified is refused whatever the opcode's grade, unless unverified is allowed", () => {
    const grades = WIRELESS_SHAPE_GRADES as Record<string, string>;
    const was = grades["guest-enable"];
    grades["guest-enable"] = "inferred"; // as if a shape had not been run on the M4
    try {
      const body = both("guest", { enable: true });
      expect(submit(body, undefined, { allowUnverified: false })).toBe("unverified");
      expect(submit(body, undefined, { allowUnverified: true })).toBe("queued");
    } finally {
      grades["guest-enable"] = was;
    }
  });
});

describe("restores", () => {
  it("never go through WIRELESS_SET", () => {
    expect(
      submit(both("guest", { enable: true }), undefined, { restoreWrite: "WIRELESS_SET" }),
    ).toBe("bad_spec");
  });
});

describe("mismatches", () => {
  it("compares a guest duration as a number: the Deco reads the int back as a string", () => {
    const p = "band2_4.guest.access_duration";
    expect(mismatches({ [p]: "3600" }, { [p]: 3600 })).toEqual([]);
    expect(mismatches({ [p]: "-1" }, { [p]: 3600 })).toEqual([p]);
    expect(mismatches({ "a.enable": "true" }, { "a.enable": true })).toEqual(["a.enable"]);
  });
});
