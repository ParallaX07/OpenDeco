import { describe, expect, it } from "vite-plus/test";
import { loadFixtures } from "../deco/fake/fixtures.ts";
import {
  buildDeviceType,
  buildIsolation,
  buildLink,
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
  wireless: fixtures.reads.get(0x400c),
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
    expect(weak("CLIENT_LIST_SET", buildIsolation(wifi, true))).toMatch(/isolation/);
    expect(weak("CLIENT_LIST_SET", { params: {} })).toMatch(/refused/);
    expect(weak("CLIENT_LIST_REMOVE", { params: { client_list: [{ mac: "a" }] } })).toMatch(/one/);
  });
});
