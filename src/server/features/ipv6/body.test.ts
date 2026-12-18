import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vite-plus/test";
import {
  ipv6SettingsSchema,
  settingsSummary,
  type Ipv6Settings,
} from "../../../shared/schemas/ipv6.ts";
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

  it("the form schema asks for IPv6 DNS and Sync IPv4 Account", () => {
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
