import { describe, expect, it } from "vite-plus/test";
import { keptChannels, type BandChannel } from "../../../shared/schemas/optimization.ts";
import { bandValue, resultValue } from "./format";

const off = (channel: number): BandChannel => ({ band: "band2_4", enabled: false, channel });
const on: BandChannel = { band: "band5_1", enabled: true, channel: 153 };

describe("a band whose switch is off", () => {
  it("still shows its channel, before and after", () => {
    expect(bandValue(off(9), false)).toBe("Off · Channel 9");
    expect(resultValue(off(9), off(2))).toBe("Off · Channel 9 → Channel 2");
    expect(resultValue(on, on)).toBe("Channel 153, unchanged");
  });

  it("counts when saying the channels were kept", () => {
    expect(keptChannels([off(9), on], [off(9), on])).toBe(true);
    expect(keptChannels([off(9), on], [off(2), on])).toBe(false);
  });
});
