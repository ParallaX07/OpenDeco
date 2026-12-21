import { describe, expect, it } from "vite-plus/test";
import { measuredValues } from "./formatValues";

describe("measuredValues", () => {
  it("labels known keys with units and hides unknown, null and empty ones", () => {
    expect(
      measuredValues({
        interfaces: 1,
        onDecoNetwork: true,
        target: "192.168.68.1",
        reason: "",
        rttMs: 12,
        lossPct: 0,
        pmtu: null,
        secretId: "x",
      }),
    ).toEqual([
      { label: "Interfaces", text: "1" },
      { label: "On the Deco's network", text: "yes" },
      { label: "Target", text: "192.168.68.1" },
      { label: "Latency", text: "12 ms" },
      { label: "Packet loss", text: "0 %" },
    ]);
  });
});
