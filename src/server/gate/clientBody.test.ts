import { describe, expect, it } from "vite-plus/test";
import { loadFixtures } from "../deco/fake/fixtures.ts";
import {
  buildDeviceType,
  buildIsolation,
  buildLink,
  buildMesh,
  buildRename,
} from "../features/clients/body.ts";
import { checkClientState, classifyClient, clientWord, removeProblem } from "./clientBody.ts";
import { weakShapeProblem } from "./shapeGrades.ts";

const fixtures = loadFixtures();
const clients = fixtures.reads.get(0x4012) as {
  client_list: ({ mac: string; name: string } & Record<string, unknown>)[];
};
const wifi = clients.client_list.find((c) => c.mac === "MAC-00000012")!;
const reads = {
  clients,
  devices: fixtures.reads.get(0x400f),
  wireless: fixtures.reads.get(0x4009),
};
const params = (b: { params?: unknown }) => b.params;

describe("client bodies", () => {
  it("tells a type change from a rename by the fresh read", () => {
    expect(checkClientState(params(buildDeviceType(wifi, "pc")), reads)).toEqual({
      ok: true,
      shape: "type",
    });
    expect(checkClientState(params(buildRename(wifi, "eA==")), reads)).toEqual({
      ok: true,
      shape: "rename",
    });
    const both = buildDeviceType({ ...wifi, name: "eA==" }, "pc");
    expect(checkClientState(params(both), reads).ok).toBe(false);
  });

  it.each([-1, 0, 3600])("refuses a rename while High Priority is on (%s left)", (remain) => {
    const on = { ...wifi, enable_priority: true, remain_time: remain };
    const body = params(buildRename(on, "eA=="));
    expect(checkClientState(body, { ...reads, clients: { client_list: [on] } })).toEqual({
      ok: false,
      why: "Choose Off for High Priority first.",
    });
  });

  it("refuses a second changed key and a key the app does not send", () => {
    const stale = buildIsolation({ ...wifi, space_id: "9" }, true);
    expect(checkClientState(params(stale), reads).ok).toBe(false);
    const extra = buildIsolation(wifi, true);
    (extra.params as { client_list: object[] }).client_list[0] = {
      ...(extra.params as { client_list: object[] }).client_list[0],
      wire_type: "wireless",
    };
    expect(classifyClient(params(extra)).kind).toBe("refused");
  });

  it("refuses a pin to a Deco that is not connected, and a malformed link_priority", () => {
    const gone = buildLink(wifi, { band_auto: true, device_auto: false, device_id: "nope" });
    expect(checkClientState(params(gone), reads)).toMatchObject({ ok: false });
    const bad = buildLink(wifi, { band_auto: false, device_auto: true });
    expect(classifyClient(params(bad)).kind).toBe("refused");
  });

  it("takes only Auto, or both pinned where the client is now, as the tried link shape", () => {
    const node = (wifi.linked_device_info as { device_id: string }).device_id;
    const other = "DEC0DE0000000000000000000000000000000001";
    const both = (device_id: string, band: string) => ({
      band_auto: false,
      band: [band],
      device_auto: false,
      device_id,
    });
    const shape = (b: { params?: unknown }, over: Partial<typeof reads> = {}) =>
      checkClientState(params(b), {
        ...reads,
        // both bands on, so a 2.4 GHz pin is judged as a shape
        wireless: { band2_4: { host: { enable: true } }, band5_1: { host: { enable: true } } },
        ...over,
      });
    const tried = { ok: true, shape: "link" };
    const untried = { ok: true, shape: "linkOther" };
    expect(shape(buildLink(wifi, { band_auto: true, device_auto: true }))).toEqual(tried);
    expect(shape(buildLink(wifi, both(node, "band5")))).toEqual(tried);
    expect(shape(buildLink(wifi, both(other, "band5")))).toEqual(untried);
    expect(shape(buildLink(wifi, both(node, "band2_4")))).toEqual(untried);
    const one = [
      { band_auto: false, band: ["band5"], device_auto: true },
      { band_auto: true, device_auto: false, device_id: node },
    ];
    for (const p of one) expect(shape(buildLink(wifi, p))).toEqual(untried);
    // offline: the Deco and band in its entry are where it was, not where it is
    const offline = { ...wifi, online: false };
    const gone = {
      ...clients,
      client_list: clients.client_list.map((c) => (c === wifi ? offline : c)),
    };
    expect(shape(buildLink(offline, both(node, "band5")), { clients: gone })).toEqual(untried);
    expect(
      shape(buildLink(offline, { band_auto: true, device_auto: true }), { clients: gone }),
    ).toEqual(tried);
  });

  it("asks for a word for a pin and for several removals only", () => {
    const pin = buildLink(wifi, { band_auto: false, band: ["band5"], device_auto: true });
    const auto = buildLink(wifi, { band_auto: true, device_auto: true });
    expect(clientWord("CLIENT_LIST_SET", pin.params)).toBe("pin");
    expect(clientWord("CLIENT_LIST_SET", auto.params)).toBeNull();
    expect(clientWord("CLIENT_LIST_REMOVE", { client_list: [{ mac: "a" }] })).toBeNull();
    expect(clientWord("CLIENT_LIST_REMOVE", { client_list: [{ mac: "a" }, { mac: "b" }] })).toBe(
      "clear",
    );
    expect(removeProblem({ client_list: [{ mac: "a" }, { mac: "a" }] })).not.toBeNull();
    expect(removeProblem({ client_list: [{ mac: "a", name: "x" }] })).not.toBeNull();
  });
});

describe("the port's second grade check", () => {
  const weak = (name: string, b: { params?: unknown }) => weakShapeProblem(name, b.params);

  it("lets the verified rename through and refuses the unverified shapes", () => {
    expect(weak("CLIENT_LIST_SET", buildRename(wifi, "eA=="))).toBeNull();
    // same keys as a rename: the gate's fresh-read check separates them
    expect(weak("CLIENT_LIST_SET", buildDeviceType(wifi, "pc"))).toBeNull();
    expect(weak("CLIENT_LIST_SET", buildIsolation(wifi, true))).toBeNull();
    expect(weak("CLIENT_LIST_SET", buildMesh(wifi, false))).toBeNull();
    expect(
      weak("CLIENT_LIST_SET", buildLink(wifi, { band_auto: true, device_auto: true })),
    ).toBeNull();
    const oneOnly = buildLink(wifi, { band_auto: false, band: ["band5"], device_auto: true });
    expect(weak("CLIENT_LIST_SET", oneOnly)).toMatch(/linkOther/);
    expect(weak("CLIENT_LIST_SET", { params: {} })).toMatch(/refused/);
    expect(weak("CLIENT_LIST_REMOVE", { params: { client_list: [{ mac: "a" }] } })).toMatch(/one/);
  });
});
