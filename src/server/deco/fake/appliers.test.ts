import { describe, expect, it } from "vite-plus/test";
import { REGISTRY } from "../registry.ts";
import { loadFixtures } from "./fixtures.ts";
import { WRITE_APPLIERS } from "./index.ts";

const fx = loadFixtures();
const apply = (op: number, params: unknown) => {
  const a = WRITE_APPLIERS[op]!;
  return a.apply(structuredClone(fx.reads.get(a.read)), params) as any;
};

describe("the fake Deco applies the Internet Connection Advanced writes", () => {
  it("every applier is a registered write with a fixture-backed read", () => {
    for (const op of [0x4227, 0x4243, 0x420e]) {
      expect(REGISTRY.find((e) => e.opcode === op)?.kind).toBe("write");
      expect(fx.reads.has(WRITE_APPLIERS[op]!.read)).toBe(true);
    }
  });

  it("MAC Clone replaces the read; WAN Port and VLAN merge into it", () => {
    expect(apply(0x4227, { enable: true, clone_mode: "custom", mac: "AA-BB-CC-DD-EE-FF" })).toEqual(
      {
        enable: true,
        clone_mode: "custom",
        mac: "AA-BB-CC-DD-EE-FF",
      },
    );
    const port = apply(0x4243, { type: "fixed", fixed_wan_port: 1 });
    expect(port).toMatchObject({ type: "fixed", fixed_wan_port: 1, linked_port: 1 });
    expect(apply(0x4243, { type: "auto" })).toMatchObject({ type: "auto", fixed_wan_port: -1 });
    const vlan = apply(0x420e, { vlan: { enable: false, iptv_enable: false } });
    expect(vlan.vlan.iptv_port).toEqual((fx.reads.get(0x420d) as any).vlan.iptv_port);
  });
});

describe("the fake Deco applies the NAT, DDNS and Static Routing writes", () => {
  it("an add replies with the new id and appends the item (docs/protocol/lan.md)", () => {
    const a = WRITE_APPLIERS[0x40b1]!;
    const cur = { port_forwarding_list: [{ port_forwarding_id: "4" }] };
    expect(a.result!(cur, {})).toEqual({ port_forwarding_id: "5" });
    expect((a.apply(cur, { protocol: "tcp" }) as any).port_forwarding_list[1]).toEqual({
      port_forwarding_id: "5",
      protocol: "tcp",
    });
    expect(WRITE_APPLIERS[0x4299]!.result!({ route_static_list: [] }, {})).toEqual({ id: "1" });
  });

  it("DDNS off clears ddns_enable and keeps the stored provider", () => {
    const read = { ddns_enable: true, ddns_info: { mode: "no_ip" } };
    expect(WRITE_APPLIERS[0x40d1]!.apply(read, { ddns_status: false })).toEqual({
      ddns_enable: false,
      ddns_info: { mode: "no_ip" },
    });
  });
});
