import { describe, expect, it } from "vite-plus/test";
import { loadFixtures } from "../../deco/fake/fixtures.ts";
import {
  classifyMacCloneParams,
  classifyVlanParams,
  classifyWanPortParams,
  checkWanPortState,
} from "../../gate/wanAdvancedBody.ts";
import {
  macCloneBody,
  macClonePaths,
  restoreMacClone,
  restoreVlan,
  restoreWanPort,
  vlanOffBody,
  vlanOffPaths,
  wanPortBody,
} from "./advancedBody.ts";

const fx = loadFixtures();
const MAC_READ = fx.reads.get(0x4226) as { enable: boolean };
const PORT_READ = fx.reads.get(0x4242) as Record<string, unknown>;
const VLAN_READ = fx.reads.get(0x420d) as { vlan: Record<string, unknown> };

describe("MAC Clone 0x4227 (wan.md section 2)", () => {
  it("builds the app's three bodies", () => {
    expect(macCloneBody({ enable: false, cloneMode: "custom", mac: "" })).toEqual({
      body: { operation: "set", params: { enable: false } },
    });
    const on = macCloneBody({ enable: true, cloneMode: "custom", mac: "aa:bb:cc:dd:ee:ff" });
    expect(on).toEqual({
      body: {
        operation: "set",
        params: { enable: true, clone_mode: "custom", mac: "AA-BB-CC-DD-EE-FF" },
      },
    });
    expect(
      "body" in
        macCloneBody({ enable: true, cloneMode: "connected_device", mac: "AA-BB-CC-DD-EE-FF" }),
    ).toBe(true);
  });

  it.each([
    "",
    "AA-BB",
    "FF-FF-FF-FF-FF-FF",
    "00-00-00-00-00-00",
    "01-00-5E-00-00-01",
    "ZZ-BB-CC-DD-EE-FF",
  ])("refuses the MAC %j", (mac) => {
    expect("why" in macCloneBody({ enable: true, cloneMode: "custom", mac })).toBe(true);
  });

  it("verifies enable, and mode and MAC only when the read reports them", () => {
    const on = { enable: true, cloneMode: "custom" as const, mac: "AA-BB-CC-DD-EE-FF" };
    expect(macClonePaths(on, MAC_READ)).toEqual(["enable"]);
    expect(
      macClonePaths(on, { enable: true, clone_mode: "custom", mac: "AA-BB-CC-DD-EE-FF" }),
    ).toEqual(["enable", "clone_mode", "mac"]);
  });

  it("restores the snapshot's state: off, or on with its mode and MAC", () => {
    expect(restoreMacClone({ enable: false }).params).toEqual({ enable: false });
    expect(
      restoreMacClone({ enable: true, clone_mode: "custom", mac: "aa-bb-cc-dd-ee-ff" }).params,
    ).toEqual({ enable: true, clone_mode: "custom", mac: "AA-BB-CC-DD-EE-FF" });
    // on without a mode and MAC cannot be put back, so the write is refused up front
    expect(() => restoreMacClone({ enable: true })).toThrow(/no clone_mode and mac/);
  });
});

describe("WAN Port 0x4243 (wan.md section 3)", () => {
  it("builds {type:auto} and {type:fixed, fixed_wan_port}", () => {
    expect(wanPortBody("auto").params).toEqual({ type: "auto" });
    expect(wanPortBody("fixed", 1).params).toEqual({ type: "fixed", fixed_wan_port: 1 });
    expect(classifyWanPortParams({ type: "fixed", fixed_wan_port: 1 }).kind).toBe("ok");
  });

  it("the gate fixes only the linked port of the Deco's own read", () => {
    expect(PORT_READ.linked_port).toBe(1);
    expect(checkWanPortState({ type: "fixed", fixed_wan_port: 1 }, PORT_READ)).toEqual({
      ok: true,
    });
    expect(checkWanPortState({ type: "fixed", fixed_wan_port: 0 }, PORT_READ)).toMatchObject({
      ok: false,
      why: expect.stringContaining("not the linked WAN port"),
    });
    expect(
      checkWanPortState({ type: "fixed", fixed_wan_port: 1 }, { ...PORT_READ, linked_port: -1 }),
    ).toMatchObject({ ok: false });
    expect(checkWanPortState({ type: "auto" }, { ...PORT_READ, linked_port: -1 })).toEqual({
      ok: true,
    });
  });

  it("restores auto, or the fixed port only when it is the linked one", () => {
    expect(restoreWanPort(PORT_READ).params).toEqual({ type: "auto" });
    expect(restoreWanPort({ ...PORT_READ, type: "fixed", fixed_wan_port: 1 }).params).toEqual({
      type: "fixed",
      fixed_wan_port: 1,
    });
    expect(() => restoreWanPort({ ...PORT_READ, type: "fixed", fixed_wan_port: 0 })).toThrow(
      /cannot be restored safely/,
    );
  });
});

describe("IPTV/VLAN 0x420E (wan.md section 4)", () => {
  it("builds the app's off body from the read, without iptv_port", () => {
    expect(vlanOffBody(VLAN_READ)?.params).toEqual({
      vlan: { enable: false, iptv_enable: false, support_tag_802_1q: false },
    });
    expect(classifyVlanParams(vlanOffBody(VLAN_READ)?.params).kind).toBe("ok");
    expect(vlanOffBody({ vlan: {} })).toBeNull();
  });

  it("verifies iptv_port, which the off body drops", () => {
    expect(vlanOffPaths(VLAN_READ)).toEqual(["vlan.enable", "vlan.iptv_enable", "vlan.iptv_port"]);
    expect(vlanOffPaths({ vlan: { support_tag_802_1q: false } })).toEqual([
      "vlan.enable",
      "vlan.iptv_enable",
    ]);
  });

  it("restores only the app's off body, from an off snapshot", () => {
    expect(restoreVlan(VLAN_READ).params).toEqual({
      vlan: { enable: false, iptv_enable: false, support_tag_802_1q: false },
    });
    expect(() => restoreVlan({})).toThrow(/no vlan object/);
  });

  it("refuses to restore a snapshot with Internet VLAN or IPTV on, and never copies names", () => {
    for (const on of [{ enable: true }, { iptv_enable: true }]) {
      expect(() =>
        restoreVlan({ vlan: { ...VLAN_READ.vlan, ...on, isp_name: "Q3VzdG9t" } }),
      ).toThrow(/cannot be restored/);
    }
  });

  it("the classifier takes only the exact off template", () => {
    const off = { enable: false, iptv_enable: false, support_tag_802_1q: false };
    expect(classifyVlanParams({ vlan: off }).kind).toBe("ok");
    for (const vlan of [
      { enable: true },
      { ...off, enable: true },
      { ...off, id: 10 },
      { ...off, isp_name: "Q3VzdG9t" },
      { enable: false, iptv_enable: false },
      { ...off, iptv_port: {} },
    ]) {
      expect(classifyVlanParams({ vlan }).kind).toBe("refused");
    }
    expect(classifyVlanParams({ vlan: off, extra: 1 }).kind).toBe("refused");
    expect(classifyMacCloneParams({ enable: false }).kind).toBe("ok");
  });
});
