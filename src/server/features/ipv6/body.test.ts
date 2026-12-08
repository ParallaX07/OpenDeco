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

  it("manual DNS sends dns1 and dns2 only; no read-only keys, no credentials", () => {
    const r = buildSetBody(
      settings({
        connectionType: "dynamic_ipv6",
        syncIpv4Account: false,
        autoDns: false,
        dns1: "2001:db8::53",
        dns2: "",
      }),
    );
    if (!r.ok) throw new Error(r.why);
    const text = JSON.stringify(r.bodies);
    expect(r.bodies.at(-1)).toMatchObject({
      params: {
        wan: {
          dial_type: "dynamic_ipv6",
          enable_auto_dns: false,
          ip_info: { dns1: "2001:db8::53" },
        },
      },
    });
    for (const bad of ["enable_share_ipv4", "user_info", "wan_version", '"ip"', 'prefix"']) {
      expect(text).not.toContain(bad);
    }
  });

  it.each([
    ["6to4", settings({ connectionType: "6to4" })],
    ["bridge", settings({ connectionType: "bridge" })],
    ["pppoev6 without sync", settings({ syncIpv4Account: false })],
    ["manual DNS without dns1", settings({ autoDns: false })],
  ])("refuses %s", (_n, s) => {
    expect(buildSetBody(s).ok).toBe(false);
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
