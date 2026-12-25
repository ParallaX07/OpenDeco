import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { makeTempDb } from "../db/testDb.ts";
import type { RouterPort } from "../deco/port.ts";
import { REGISTRY } from "../deco/registry.ts";
import { createGate, type WriteSpec } from "./jobs.ts";
import { createLockout } from "./lockout.ts";
import { GateRefusedError } from "./policy.ts";

// Every one: a test may build several gates.
const cleanups: (() => void)[] = [];
afterEach(() => cleanups.splice(0).forEach((c) => c()));

// A port that fails the test if anything reaches it.
const touched: string[] = [];
const port: RouterPort = {
  read: async (n) => void touched.push(`read ${n}`),
  write: async (n) => void touched.push(`write ${n}`),
};

function gateWith(
  over: {
    enabledAreas?: string[];
    allowUnverified?: boolean;
    enabledGuarded?: ReadonlySet<number>;
  } = {},
) {
  const t = makeTempDb();
  cleanups.push(() => t.cleanup());
  touched.length = 0;
  const gate = createGate({
    db: t.db,
    port,
    mode: "fake",
    session: {
      status: () => ({ readOnly: false, firmware: null }) as never,
      probeReachable: async () => true,
    },
    lockout: createLockout(),
    enabledAreas: over.enabledAreas ?? ["led"],
    allowUnverified: over.allowUnverified,
    enabledGuarded: over.enabledGuarded,
  });
  return gate;
}

const spec = (over: Partial<WriteSpec> = {}): WriteSpec => ({
  area: "led",
  write: "AUTO_LED_SET",
  read: "AUTO_LED_GET",
  body: { operation: "set", params: { enable: false } },
  paths: ["enable"],
  restore: () => ({ operation: "set", params: { enable: true } }),
  ...over,
});

const refusal = (fn: () => unknown) => {
  try {
    fn();
  } catch (err) {
    expect(err).toBeInstanceOf(GateRefusedError);
    return (err as GateRefusedError).reason;
  }
  return "not refused";
};

describe("gate policy", () => {
  it("refuses a write when its area is off (writes default to off)", () => {
    expect(refusal(() => gateWith({ enabledAreas: [] }).submit(spec()))).toBe("area_off");
    expect(touched).toEqual([]);
  });

  it("refuses a write below m4-verified unless the gate allows unverified", () => {
    const entry = REGISTRY.find((e) => e.name === "DDNS_SET")!;
    expect(entry.grade).not.toBe("m4-verified");
    const ddns = spec({
      area: "ddns",
      write: "DDNS_SET",
      read: "DDNS_GET",
      body: { operation: "set", params: { ddns_status: false } },
      paths: ["ddns_status"],
    });
    expect(refusal(() => gateWith({ enabledAreas: ["ddns"] }).submit(ddns))).toBe("unverified");
    expect(touched).toEqual([]);
  });

  it("a guarded opcode that is enabled still refuses a body it does not accept", () => {
    const g = gateWith({ enabledAreas: ["wifi"], allowUnverified: true });
    // WIRELESS_SET is enabled (2026-12-09); this spec's body is not a Wi-Fi body.
    expect(
      refusal(() => g.submit(spec({ area: "wifi", write: "WIRELESS_SET", read: "WIRELESS_GET" }))),
    ).toBe("bad_spec");
    expect(touched).toEqual([]);
  });

  it("MAC_CLONE_SET accepts only its two whole templates, with a valid unicast MAC", () => {
    const g = gateWith({ enabledAreas: ["mac-clone"], allowUnverified: true });
    const mac = (params: Record<string, unknown>) =>
      spec({
        area: "mac-clone",
        write: "MAC_CLONE_SET",
        read: "MAC_CLONE_GET",
        body: { operation: "set", params },
        paths: ["enable"],
        confirm: "mac-clone",
      });
    for (const params of [
      { enable: true },
      { enable: false, mac: "AA-BB" },
      { mac: "AA-BB-CC-DD-EE-FF" },
      { enable: true, clone_mode: "custom" },
      { enable: true, clone_mode: "default", mac: "AA-BB-CC-DD-EE-FF" },
      { enable: true, clone_mode: "custom", mac: "aa:bb:cc:dd:ee:ff" },
      { enable: true, clone_mode: "custom", mac: "FF-FF-FF-FF-FF-FF" },
      { enable: true, clone_mode: "custom", mac: "00-00-00-00-00-00" },
      { enable: true, clone_mode: "custom", mac: "01-00-5E-00-00-01" },
      {},
    ]) {
      expect(
        refusal(() => g.check(mac(params))),
        JSON.stringify(params),
      ).toBe("bad_spec");
    }
    // the two templates pass the body check (then refused only as guarded)
    expect(refusal(() => g.check(mac({ enable: false })))).toBe("guarded");
    expect(
      refusal(() => g.check(mac({ enable: true, clone_mode: "custom", mac: "AA-BB-CC-DD-EE-FF" }))),
    ).toBe("guarded");
    // and below m4-verified without the live capability
    const app = gateWith({ enabledAreas: ["mac-clone"] });
    expect(refusal(() => app.check(mac({ enable: false })))).toBe("unverified");
  });

  it("FIXED_WAN_PORT_SET and VLAN_SET take only their templates; IPTV_SET is no write at all", () => {
    const g = gateWith({
      enabledAreas: ["wan-port", "iptv"],
      allowUnverified: true,
      enabledGuarded: new Set([0x4243, 0x420e]),
    });
    const w = (write: string, area: string, read: string, params: Record<string, unknown>) =>
      spec({
        area,
        write,
        read,
        body: { operation: "set", params },
        paths: ["x"],
        expected: { x: 1 },
        confirm: area,
      });
    const port = (p: Record<string, unknown>) =>
      w("FIXED_WAN_PORT_SET", "wan-port", "FIXED_WAN_PORT_GET", p);
    const vlan = (p: Record<string, unknown>) => w("VLAN_SET", "iptv", "VLAN_GET", p);
    expect(() => g.check(port({ type: "auto" }))).not.toThrow();
    expect(() => g.check(port({ type: "fixed", fixed_wan_port: 1 }))).not.toThrow();
    for (const p of [
      { fixed_wan_port: 1 },
      { type: "fixed" },
      { type: "fixed", fixed_wan_port: "1" },
      { type: "fixed", fixed_wan_port: -1 },
      { type: "auto", fixed_wan_port: 1 },
    ]) {
      expect(
        refusal(() => g.check(port(p))),
        JSON.stringify(p),
      ).toBe("bad_spec");
    }
    const off = { vlan: { enable: false, iptv_enable: false, support_tag_802_1q: false } };
    expect(() => g.check(vlan(off))).not.toThrow();
    for (const p of [
      {},
      { vlan: {} },
      { vlan: { enable: "no" } },
      { vlan: { enable: true, id: "10" } },
      { vlan: { enable: true, surprise: 1 } },
      { ...off, lan: {} },
    ]) {
      expect(
        refusal(() => g.check(vlan(p))),
        JSON.stringify(p),
      ).toBe("bad_spec");
    }
    expect(refusal(() => g.check(w("IPTV_SET", "iptv", "IPTV_GET", { enable: false })))).toBe(
      "unknown_write",
    );
  });

  it("an enabled guarded write needs the typed word, every call", () => {
    const ipv6 = (confirm?: string) =>
      spec({
        area: "ipv6",
        write: "IPV6_SET",
        read: "IPV6_GET",
        body: { operation: "set", params: { enable_ipv6: false } },
        paths: ["enable_ipv6"],
        restore: undefined,
        confirm,
      });
    const g = () => gateWith({ enabledAreas: ["ipv6"], allowUnverified: true });
    expect(refusal(() => g().submit(ipv6()))).toBe("unconfirmed");
    expect(refusal(() => g().submit(ipv6("yes")))).toBe("unconfirmed");
    expect(refusal(() => g().submit(ipv6("IPV6")))).toBe("unconfirmed");
    expect(touched).toEqual([]);
    // the right word passes the policy (the job is queued, then runs on the stub port)
    expect(refusal(() => g().submit(ipv6("ipv6")))).toBe("not refused");
  });

  it("refuses a spec whose area is not the write's registry area", () => {
    const g = gateWith({ enabledAreas: ["led", "clients"], allowUnverified: true });
    expect(refusal(() => g.submit(spec({ area: "clients" })))).toBe("wrong_area");
    expect(touched).toEqual([]);
  });

  it("refuses names that are not registry writes/reads", () => {
    const g = gateWith({ allowUnverified: true });
    expect(refusal(() => g.submit(spec({ write: "AUTO_LED_GET" })))).toBe("unknown_write");
    expect(refusal(() => g.submit(spec({ read: "AUTO_LED_SET" })))).toBe("unknown_read");
    expect(refusal(() => g.submit(spec({ write: "NOPE" })))).toBe("unknown_write");
  });

  it("refuses a malformed spec before queueing anything", () => {
    const g = gateWith({ allowUnverified: true });
    expect(refusal(() => g.submit(spec({ restore: undefined })))).toBe("bad_spec");
    expect(refusal(() => g.submit(spec({ paths: [] })))).toBe("bad_spec");
    expect(refusal(() => g.submit(spec({ paths: ["time_begin"] })))).toBe("bad_spec");
  });
});

describe("allowUnverified stays out of app code", () => {
  const src = join(import.meta.dirname, "..", "..");
  const files: { path: string; text: string }[] = [];
  const walk = (dir: string) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, e.name);
      if (e.isDirectory()) {
        if (e.name !== "node_modules") walk(full);
      } else if (/\.tsx?$/.test(e.name) && !/\.test\.tsx?$/.test(e.name)) {
        files.push({
          path: relative(src, full).replaceAll("\\", "/"),
          text: readFileSync(full, "utf8"),
        });
      }
    }
  };
  walk(src);

  it("enabledGuarded (the tests' hook) is mentioned only by the gate, the port and the session", () => {
    const mentions = files.filter((f) => f.text.includes("enabledGuarded")).map((f) => f.path);
    expect(mentions.toSorted()).toEqual([
      "server/deco/port.ts",
      "server/deco/session.ts",
      "server/gate/jobs.ts",
      "server/gate/policy.ts",
    ]);
  });

  it("is mentioned only by the port, the gate and the env-free policy code", () => {
    const allowlist = [
      "server/deco/denylist.ts", // comment
      "server/deco/port.ts",
      "server/deco/registry.ts", // comment
      "server/deco/session.ts", // the userAction read check
      "server/gate/jobs.ts",
      "server/gate/policy.ts",
    ];
    const mentions = files.filter((f) => f.text.includes("allowUnverified")).map((f) => f.path);
    expect(mentions.toSorted()).toEqual(allowlist);
  });

  it("no source file passes it to createGate", () => {
    for (const f of files) {
      if (f.path === "server/gate/jobs.ts") continue;
      for (const m of f.text.matchAll(/createGate\(([\s\S]*?)\n?\}\);/g)) {
        expect(m[1], f.path).not.toContain("allowUnverified");
      }
    }
  });
});

describe("live-only capabilities stay in scripts/live/", () => {
  const root = join(import.meta.dirname, "..", "..", "..");
  const offenders = (dir: string, re: RegExp): string[] => {
    const hits: string[] = [];
    const walk = (d: string) => {
      for (const e of readdirSync(d, { withFileTypes: true })) {
        const full = join(d, e.name);
        if (e.isDirectory()) {
          if (e.name !== "node_modules") walk(full);
        } else if (/\.tsx?$/.test(e.name) && !/\.test\.tsx?$/.test(e.name)) {
          if (re.test(readFileSync(full, "utf8")))
            hits.push(relative(root, full).replaceAll("\\", "/"));
        }
      }
    };
    walk(dir);
    return hits;
  };

  it("only scripts/live/ turns allowUnverified on or opens the live database file", () => {
    const re = /allowUnverified\s*:\s*true|dbFileFor\(\s*["']live["']\s*\)/;
    const hits = [
      ...offenders(join(root, "src"), re),
      ...offenders(join(root, "scripts"), re),
    ].filter((p) => !p.startsWith("scripts/live/"));
    expect(hits).toEqual([]);
  });

  it("the canary script does use both (the scan above is not vacuous)", () => {
    const text = readFileSync(join(root, "scripts/live/canary-led.ts"), "utf8");
    expect(text).toMatch(/allowUnverified: true/);
    expect(text).toMatch(/dbFileFor\("live"\)/);
  });
});

// Amendment 2026-12-20: the panel may send IPV6_SET's untested shapes when the user accepts
// them. Only that write, only in the ipv6 area, only with the typed word.
describe("acceptUnverified (IPV6_SET only)", () => {
  const weakBody = {
    operation: "set",
    params: {
      enable_ipv6: true,
      wan: {
        dial_type: "dynamic_ipv6",
        enable_auto_dns: true,
        get_addr_type: "auto",
        enable_prefix_delegation: true,
      },
      lan: { assigned_type: "slaac" },
    },
  };
  const ipv6 = (over: Partial<WriteSpec> = {}) =>
    spec({
      area: "ipv6",
      write: "IPV6_SET",
      read: "IPV6_GET",
      body: weakBody,
      paths: ["enable_ipv6"],
      disruptive: true,
      restore: undefined,
      confirm: "ipv6",
      ...over,
    });

  it("refuses an IPV6_SET body outside the app's template whatever is allowed", () => {
    const outside = {
      operation: "set",
      params: { enable_ipv6: true, wan: { dial_type: "6to4", get_addr_type: "auto" } },
    };
    const accepted = gateWith({ enabledAreas: ["ipv6"] });
    expect(refusal(() => accepted.check(ipv6({ body: outside, acceptUnverified: true })))).toBe(
      "bad_spec",
    );
    const scripts = gateWith({ enabledAreas: ["ipv6"], allowUnverified: true });
    expect(refusal(() => scripts.check(ipv6({ body: outside })))).toBe("bad_spec");
    // a lead request outside the template is refused the same way
    expect(
      refusal(() => accepted.check(ipv6({ acceptUnverified: true, leadRequests: [outside] }))),
    ).toBe("bad_spec");
    expect(touched).toEqual([]);
  });

  it("refuses an IPV6_SET body missing a key the app always sends, or with plain-text credentials", () => {
    const pppoe = {
      dial_type: "pppoev6",
      get_addr_type: "auto",
      enable_auto_dns: true,
      enable_share_ipv4: false,
      user_info: { username: "dXNlcg==", password: "cGFzcw==" },
    };
    const accepted = gateWith({ enabledAreas: ["ipv6"] });
    const body = (wan: Record<string, unknown>) => ({
      operation: "set",
      params: { enable_ipv6: true, wan },
    });
    // the complete body passes the template (and stops only at the word check)
    expect(refusal(() => accepted.check(ipv6({ body: body(pppoe), acceptUnverified: true })))).toBe(
      "not refused",
    );
    const without = (k: string) => {
      const { [k]: _gone, ...rest } = pppoe as Record<string, unknown>;
      return rest;
    };
    for (const wan of [
      without("enable_auto_dns"),
      without("get_addr_type"),
      without("enable_share_ipv4"),
      without("dial_type"),
      { ...pppoe, enable_auto_dns: false }, // manual DNS with no ip_info
      { ...pppoe, user_info: { username: "isp-user", password: "cGFzcw==" } }, // not base64
    ]) {
      expect(refusal(() => accepted.check(ipv6({ body: body(wan), acceptUnverified: true })))).toBe(
        "bad_spec",
      );
    }
    expect(touched).toEqual([]);
  });

  it("lets an untested IPV6_SET shape through only with the flag and the word", () => {
    const g = () => gateWith({ enabledAreas: ["ipv6"] });
    expect(refusal(() => g().check(ipv6()))).toBe("unverified");
    expect(refusal(() => g().check(ipv6({ acceptUnverified: true, confirm: "nope" })))).toBe(
      "unverified",
    );
    expect(refusal(() => g().check(ipv6({ acceptUnverified: true })))).toBe("not refused");
    // the lead requests are checked the same way
    expect(
      refusal(() =>
        g().check(ipv6({ acceptUnverified: true, leadRequests: [weakBody], confirm: "nope" })),
      ),
    ).toBe("unverified");
    expect(touched).toEqual([]);
  });

  it("no other write or area accepts the flag, whatever its grade", () => {
    const writes = REGISTRY.filter((e) => e.kind === "write" && e.name !== "IPV6_SET");
    expect(writes.length).toBeGreaterThan(5);
    for (const e of writes) {
      const read = REGISTRY.find((r) => r.kind === "read")!.name;
      const area = e.area ?? "";
      const g = gateWith({ enabledAreas: [area], allowUnverified: true });
      expect(
        refusal(() =>
          g.check(
            spec({
              area,
              write: e.name,
              read,
              confirm: e.confirmWord,
              acceptUnverified: true,
            }),
          ),
        ),
        e.name,
      ).toBe("bad_spec");
    }
    // IPV6_SET named under another area is refused as well
    const g = gateWith({ enabledAreas: ["ipv6", "wan"] });
    expect(refusal(() => g.check(ipv6({ area: "wan", acceptUnverified: true })))).toBe("bad_spec");
    expect(touched).toEqual([]);
  });
});

// The flag reaches the gate from one place only: the IPv6 settings service. A scan so
// no other feature or route can start passing it.
describe("acceptUnverified is only set by the IPv6 settings path", () => {
  it("appears in no other non-test source file", () => {
    const root = join(import.meta.dirname, "../../..");
    const allowed = new Set([
      "src/shared/schemas/ipv6.ts", // the request field
      "src/server/features/ipv6/ipv6.ts", // the one caller that sets it
      "src/server/gate/jobs.ts", // carries it to the policy and the port
      "src/server/db/schema.ts", // the job row keeps it, so an undo after a restart has it
      "src/server/gate/policy.ts",
      "src/server/deco/port.ts",
      "src/client/features/ipv6/SettingsForm.tsx",
      "src/client/features/ipv6/Ipv6Screen.tsx",
      "src/client/features/ipv6/useIpv6.ts",
      "scripts/live/ipv6-change.ts", // the user-present IPv6 cycle
    ]);
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir, { withFileTypes: true })) {
        const p = join(dir, name.name);
        if (name.isDirectory()) walk(p);
        else if (/\.tsx?$/.test(name.name) && !/\.test\.tsx?$/.test(name.name)) files.push(p);
      }
    };
    walk(join(root, "src"));
    walk(join(root, "scripts"));
    const using = files
      .filter((f) => /acceptUnverified/.test(readFileSync(f, "utf8")))
      .map((f) => relative(root, f).replaceAll("\\", "/"));
    expect(using.filter((f) => !allowed.has(f))).toEqual([]);
  });
});
