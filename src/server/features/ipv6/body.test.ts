import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vite-plus/test";
import {
  ASSIGNED_TYPES,
  DIAL_TYPES,
  GET_ADDR_TYPES,
  ipv6SettingsSchema,
  settingsSummary,
  untestedSettings,
  type Ipv6Settings,
} from "../../../shared/schemas/ipv6.ts";
import { ipv6Shapes, weakIpv6Shapes } from "../../gate/ipv6Body.ts";
import { keptUntested } from "../../gate/rollback.ts";
import type { WriteJobRow } from "../../repos/writeJobsRepo.ts";
import { FIXTURES_DIR } from "../../deco/fake/fixtures.ts";
import { buildSetBody, buildWritebackBody } from "./body.ts";
import { settingsFromRead } from "./ipv6.ts";
import { ipv6ReadSchema } from "../../../shared/schemas/ipv6.ts";

const load = (rel: string) => JSON.parse(readFileSync(join(FIXTURES_DIR, rel), "utf8")) as unknown;
const ON = load("0x4006_IPV6_GET.json");
const OFF = load("variants/0x4006_IPV6_GET.off.json");

const settings = (over: Partial<Ipv6Settings> = {}): Ipv6Settings => ({
  enabled: true,
  connectionType: "pppoev6",
  syncIpv4Account: true,
  username: "",
  password: "",
  getAddrType: "auto",
  prefixDelegation: true,
  autoDns: true,
  dns1: "",
  dns2: "",
  assignedType: "slaac",
  ...over,
});

describe("schemas against the M4 fixtures", () => {
  it("the on and off reads parse and round-trip to form values", () => {
    expect(ipv6ReadSchema.parse(ON)).toEqual(ON);
    expect(ipv6ReadSchema.parse(OFF)).toEqual(OFF);
    const on = settingsFromRead(ipv6ReadSchema.parse(ON));
    expect(on.settings).toEqual(settings());
    const lacking = structuredClone(ON) as { wan: Record<string, unknown> };
    delete lacking.wan.enable_auto_dns;
    expect(settingsFromRead(ipv6ReadSchema.parse(lacking))).toMatchObject({ settings: null });
    expect(ipv6SettingsSchema.safeParse(on.settings).success).toBe(true);
    expect(settingsFromRead(ipv6ReadSchema.parse(OFF)).settings).toMatchObject({ enabled: false });
  });

  it("the form schema asks for IPv6 DNS and the own account's Username", () => {
    expect(ipv6SettingsSchema.safeParse(settings({ syncIpv4Account: false })).success).toBe(false);
    expect(
      ipv6SettingsSchema.safeParse(settings({ autoDns: false, dns1: "1.1.1.1" })).success,
    ).toBe(false);
    expect(
      ipv6SettingsSchema.safeParse(settings({ autoDns: false, dns1: "2001:db8::53" })).success,
    ).toBe(true);
  });
});

describe("buildSetBody", () => {
  it("off is the single verified flag body", () => {
    expect(buildSetBody(settings({ enabled: false }), ON)).toEqual({
      ok: true,
      kind: "off",
      bodies: [{ operation: "set", params: { enable_ipv6: false } }],
    });
  });

  it("an unchanged on form ends in the write-back script's body, after the wan-only request", () => {
    const r = buildSetBody(settingsFromRead(ipv6ReadSchema.parse(ON)).settings!, ON);
    const wb = buildWritebackBody(ON);
    if (!r.ok || !wb.ok) throw new Error("expected bodies");
    expect(r.bodies).toHaveLength(2);
    expect(r.bodies[1]).toEqual(wb.body);
    // "older + lan" (the M4): first {enable_ipv6, wan}, no lan
    expect(r.bodies[0]).toEqual({
      operation: "set",
      params: { enable_ipv6: true, wan: (wb.body.params as { wan: unknown }).wan },
    });
  });

  it("a read with wan_version >= 1 takes the single full body", () => {
    const r = buildSetBody(settings(), { enable_ipv6: false, wan_version: 1 });
    expect(r).toMatchObject({ ok: true, kind: "on" });
    if (r.ok) expect(r.bodies).toHaveLength(1);
  });

  const params = (r: ReturnType<typeof buildSetBody>) => (r.ok ? r.bodies.map((b) => b.params) : r);

  it("manual DNS adds wan.ip_info (docs/protocol/wan.md 5.2)", () => {
    const r = buildSetBody(settings({ autoDns: false, dns1: "2001:db8::53", dns2: "" }), ON);
    expect((params(r) as object[])[1]).toMatchObject({
      wan: { enable_auto_dns: false, ip_info: { dns1: "2001:db8::53", dns2: "" } },
    });
  });

  it("dynamic_ipv6 has no enable_share_ipv4; 6to4 has no address type or prefix delegation", () => {
    const dyn = params(
      buildSetBody(settings({ connectionType: "dynamic_ipv6", getAddrType: "stateful" }), ON),
    );
    expect((dyn as { wan: object }[])[1]!.wan).toEqual({
      dial_type: "dynamic_ipv6",
      enable_auto_dns: true,
      get_addr_type: "stateful",
      enable_prefix_delegation: true,
    });
    const t4 = params(buildSetBody(settings({ connectionType: "6to4" }), ON));
    expect((t4 as { wan: object; lan: object }[])[1]).toEqual({
      enable_ipv6: true,
      wan: { dial_type: "6to4", enable_auto_dns: true },
      lan: { assigned_type: "slaac" },
    });
  });

  it("bridge is the app's two requests, the second with an empty lan (wan.md 5.3)", () => {
    expect(params(buildSetBody(settings({ connectionType: "bridge" }), ON))).toEqual([
      { enable_ipv6: true, wan: { dial_type: "bridge" } },
      { enable_ipv6: true, wan: { dial_type: "bridge" }, lan: {} },
    ]);
    // wan_version >= 1: the single full body, still with lan: {}
    expect(
      params(
        buildSetBody(settings({ connectionType: "bridge" }), { ...(ON as object), wan_version: 1 }),
      ),
    ).toEqual([{ enable_ipv6: true, wan: { dial_type: "bridge" }, lan: {} }]);
  });

  it("sends the exact enum wire strings of wan.md 5.1", () => {
    const wire = (o: Partial<Ipv6Settings>) =>
      (
        params(buildSetBody(settings(o), ON)) as { wan: Record<string, unknown>; lan: object }[]
      )[1]!;
    expect(wire({ connectionType: "dynamic_ipv6", getAddrType: "stateful" }).wan).toMatchObject({
      dial_type: "dynamic_ipv6",
      get_addr_type: "stateful",
    });
    expect(wire({ getAddrType: "stateless" }).wan.get_addr_type).toBe("stateless");
    expect(wire({ getAddrType: "non_address" }).wan.get_addr_type).toBe("non_address");
    expect(wire({ assignedType: "nd_proxy" }).lan).toEqual({ assigned_type: "nd_proxy" });
    expect(wire({ assignedType: "rdnss" }).lan).toEqual({ assigned_type: "rdnss" });
  });

  it("prefix delegation off and Assigned Type nd_proxy / rdnss are sent as asked", () => {
    const pd = params(buildSetBody(settings({ prefixDelegation: false }), ON));
    expect((pd as { wan: object }[])[0]!.wan).toMatchObject({ enable_prefix_delegation: false });
    for (const t of ["nd_proxy", "rdnss"] as const) {
      const r = params(buildSetBody(settings({ assignedType: t }), ON));
      expect((r as { lan: object }[])[1]!.lan).toEqual({ assigned_type: t });
    }
  });

  it.each([
    ["pppoev6 without sync", settings({ syncIpv4Account: false })],
    ["manual DNS without dns1", settings({ autoDns: false })],
  ])("refuses %s", (_n, s) => {
    expect(buildSetBody(s).ok).toBe(false);
  });
});

describe("buildWritebackBody refusals", () => {
  const wan = (over: Record<string, unknown>) => ({
    ...(ON as { wan: object }),
    wan: { ...(ON as { wan: object }).wan, ...over },
  });
  it.each([
    ["manual DNS", wan({ enable_auto_dns: false, ip_info: { dns1: "2001:db8::53" } })],
    ["dynamic_ipv6", wan({ dial_type: "dynamic_ipv6" })],
    ["stateful address", wan({ get_addr_type: "stateful" })],
    ["Assigned Type rdnss", { ...(ON as object), lan: { assigned_type: "rdnss" } }],
    ["PD off", wan({ enable_prefix_delegation: false })],
  ])("refuses %s", (_n, read) => {
    expect(buildWritebackBody(read).ok).toBe(false);
  });
});

describe("settingsSummary", () => {
  it("lists type, Sync IPv4, address type, PD, DNS and assigned type", () => {
    expect(settingsSummary(settings()).map((r) => r.label)).toEqual([
      "IPv6",
      "Internet Connection Type",
      "Sync IPv4 Account",
      "Get IPv6 Address",
      "Prefix Delegation",
      "DNS Address",
      "Assigned Type",
    ]);
    expect(settingsSummary(settings({ enabled: false }))).toEqual([
      { label: "IPv6", value: "Off" },
    ]);
  });
});

describe("untested settings (amendment 2026-12-20)", () => {
  // The names the confirm dialog lists are exactly the settings whose body shapes the gate
  // grades below m4-verified: none for a tested change, some for every untested one.
  it("untestedSettings agrees with the gate's shape grades for every form combination", () => {
    let checked = 0;
    for (const connectionType of DIAL_TYPES)
      for (const syncIpv4Account of [true, false])
        for (const getAddrType of GET_ADDR_TYPES)
          for (const prefixDelegation of [true, false])
            for (const autoDns of [true, false])
              for (const assignedType of ASSIGNED_TYPES)
                for (const base of [ON, OFF]) {
                  const d = settings({
                    connectionType,
                    syncIpv4Account,
                    getAddrType,
                    prefixDelegation,
                    autoDns,
                    dns1: autoDns ? "" : "2001:db8::53",
                    assignedType,
                    username: "isp-user",
                    password: "pppoe-pass-zz",
                  });
                  const built = buildSetBody(d, base);
                  if (!built.ok) throw new Error(built.why);
                  const weak = built.bodies.flatMap((b) => weakIpv6Shapes(b.params));
                  expect(untestedSettings(d).length > 0, JSON.stringify(d)).toBe(weak.length > 0);
                  checked++;
                }
    expect(checked).toBe(4 * 2 * 4 * 2 * 2 * 4 * 2);
    expect(untestedSettings(settings({ enabled: false }))).toEqual([]);
  });

  it("PPPoE with its own account from another state sends both fields, base64", () => {
    const r = buildSetBody(
      settings({ syncIpv4Account: false, username: "isp-üser", password: "p@ss word" }),
      ON,
    );
    if (!r.ok) throw new Error(r.why);
    const wan = r.bodies.at(-1)!.params.wan as Record<string, unknown>;
    expect(wan.enable_share_ipv4).toBe(false);
    expect(wan.user_info).toEqual({
      username: Buffer.from("isp-üser", "utf8").toString("base64"),
      password: Buffer.from("p@ss word", "utf8").toString("base64"),
    });
    expect(ipv6Shapes(r.bodies.at(-1)!.params)).toEqual(
      expect.arrayContaining(["sync-off", "own-account"]),
    );
    // no password: refused, nothing built
    expect(buildSetBody(settings({ syncIpv4Account: false, username: "u" }), ON)).toMatchObject({
      ok: false,
    });
  });

  it("from the same own account, only the changed fields (none: no user_info)", () => {
    const own = {
      enable_ipv6: true,
      wan: {
        dial_type: "pppoev6",
        get_addr_type: "auto",
        enable_prefix_delegation: true,
        enable_auto_dns: true,
        enable_share_ipv4: false,
        user_info: { username: Buffer.from("isp-user").toString("base64") },
      },
      lan: { assigned_type: "slaac" },
    };
    const wanOf = (d: Partial<Ipv6Settings>) => {
      const r = buildSetBody(settings({ syncIpv4Account: false, ...d }), own);
      if (!r.ok) throw new Error(r.why);
      return r.bodies.at(-1)!.params.wan as Record<string, unknown>;
    };
    expect(wanOf({ username: "isp-user" })).not.toHaveProperty("user_info");
    expect(wanOf({ username: "isp-user", password: "x" }).user_info).toEqual({
      password: Buffer.from("x").toString("base64"),
    });
    expect(wanOf({ username: "new" }).user_info).toEqual({
      username: Buffer.from("new").toString("base64"),
    });
    // The read gives the username back for the form, never a password.
    const read = settingsFromRead(ipv6ReadSchema.parse(own)).settings!;
    expect(read).toMatchObject({ syncIpv4Account: false, username: "isp-user", password: "" });
  });

  it("the summary never shows a password", () => {
    const rows = settingsSummary(
      settings({ syncIpv4Account: false, username: "isp-user", password: "pppoe-pass-zz" }),
    );
    expect(JSON.stringify(rows)).not.toContain("pppoe-pass-zz");
    expect(rows).toContainEqual({ label: "Password", value: "New password" });
  });

  it("a kept IPV6_SET records its untested shapes in the audit text; a tested one does not", () => {
    const job = (params: unknown) =>
      ({
        name: "IPV6_SET",
        state: "done",
        leadJson: null,
        requestJson: JSON.stringify({ operation: "set", params }),
      }) as WriteJobRow;
    const tested = buildSetBody(settings(), OFF);
    const pdOff = buildSetBody(settings({ prefixDelegation: false }), OFF);
    if (!tested.ok || !pdOff.ok) throw new Error("build");
    expect(keptUntested(job(tested.bodies.at(-1)!.params))).toBe("");
    expect(keptUntested(job(pdOff.bodies.at(-1)!.params))).toMatch(
      /untested IPV6_SET shapes ran: .*pd-off.*connectivity check passed, kept by the user/,
    );
    expect(keptUntested({ ...job(pdOff.bodies.at(-1)!.params), name: "IPV4_SET" })).toBe("");
  });
});
