import { describe, expect, it } from "vite-plus/test";
import { getPath, otherWifiChanges, pickPaths } from "./verify.ts";

const read = {
  client_list: [
    { mac: "AA-BB", name: "x" },
    { mac: "CC-DD", name: "y" },
  ],
};

it("picks a list element by key=value, whatever its position", () => {
  expect(getPath(read, "client_list.[mac=CC-DD].name")).toBe("y");
  expect(
    getPath({ client_list: [...read.client_list].reverse() }, "client_list.[mac=CC-DD].name"),
  ).toBe("y");
});

it("is undefined when no element matches or the value is not a list", () => {
  expect(getPath(read, "client_list.[mac=EE-FF].name")).toBeUndefined();
  expect(getPath({ client_list: { mac: "AA-BB" } }, "client_list.[mac=AA-BB].mac")).toBeUndefined();
  expect(pickPaths(read, ["client_list.0.mac", "client_list.length"])).toEqual({
    "client_list.0.mac": "AA-BB",
    "client_list.length": 2,
  });
});

it("counts a list with #, and an absent list as empty", () => {
  expect(getPath(read, "client_list.#")).toBe(2);
  expect(getPath({ max_count: 5 }, "client_list.#")).toBe(0);
  expect(getPath({ client_list: "x" }, "client_list.#")).toBeUndefined();
  expect(getPath(undefined, "client_list.#")).toBeUndefined();
});

describe("otherWifiChanges", () => {
  it("names a changed guest field, but not the guest timer that counts by itself", () => {
    const read = (enable: boolean, remain_time: number) => ({
      band2_4: { guest: { enable, remain_time }, backhaul: { channel: remain_time } },
    });
    expect(otherWifiChanges(read(false, -783504), read(false, -783700))).toEqual([]);
    expect(otherWifiChanges(read(false, 1), read(true, 2))).toEqual(["band2_4.guest.enable"]);
  });
});
