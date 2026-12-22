// The classifier's newer templates (guest local access and limit, IoT): each whole template
// passes; anything mixed or extended is refused.

import { describe, expect, it } from "vite-plus/test";
import { weakShapeProblem } from "./shapeGrades.ts";
import { WIFI_SCHEDULE_SHAPE_GRADES, wifiScheduleShape } from "./wifiScheduleBody.ts";
import { wpsVerifyProblem } from "./wpsBody.ts";
import { classifyWirelessParams } from "./wirelessBody.ts";

const b64 = (s: string) => Buffer.from(s).toString("base64");
const iot = {
  enable: true,
  ssid: b64("Things"),
  password: b64("things-pass-1"),
  encryption_mode: "wpa2",
  enable_wpa3: false,
  need_set_vlan: false,
};
const both = (v: object) => ({ band2_4: v, band5_1: v });
const kind = (params: unknown) => classifyWirelessParams(params).kind;

describe("WIRELESS_SET templates", () => {
  it("takes the whole iot object on both bands, or 2.4 GHz alone turning on", () => {
    expect(kind(both({ iot }))).toBe("iot");
    expect(kind({ band2_4: { iot } })).toBe("iot");
    expect(kind({ band5_1: { iot } })).toBe("refused");
    expect(kind({ band2_4: { iot: { ...iot, enable: false } } })).toBe("refused");
    expect(kind(both({ iot: { enable: true } }))).toBe("refused");
    expect(kind(both({ iot: { ...iot, password: "" } }))).toBe("refused");
  });

  it("refuses mixed bodies", () => {
    const host = { enable: true };
    for (const params of [
      both({ iot, guest: { enable: true } }),
      both({ iot, host }),
      both({ iot, radio: {} }),
      both({ iot, backhaul: {} }),
      { band2_4: { iot }, band5_1: { guest: { enable: true } } },
      { band2_4: { iot }, band5_1: { host } },
      both({ guest: { host_isolation: true, enable: true } }),
      both({ guest: { host_isolation: true, client_isolation: true } }),
    ]) {
      expect(kind(params), JSON.stringify(params)).toBe("refused");
    }
  });

  it("grades the new shapes below m4-verified, so the port refuses them too", () => {
    for (const params of [both({ iot }), both({ guest: { host_isolation: false } })]) {
      expect(weakShapeProblem("WIRELESS_SET", params)).toMatch(/below m4-verified/);
    }
  });
});

describe("schedule and WPS proofs", () => {
  const read = { enable: true, time_begin: 0, time_end: 420, enable_band2_4: false };
  const off = { ...read, enable: false, has_set_wifi_schedule: true };

  it("turning a running schedule off is its own, unverified shape", () => {
    expect(wifiScheduleShape(off, { ...read, has_set_wifi_schedule: true })).toBe("turn-off");
    expect(wifiScheduleShape(off, { ...off })).toBe("off");
    expect([WIFI_SCHEDULE_SHAPE_GRADES["turn-off"], WIFI_SCHEDULE_SHAPE_GRADES.off]).toEqual([
      "inferred",
      "upstream-verified",
    ]);
  });

  it("a join proves a WPS start only if none was recorded before it", () => {
    const item = {
      device_id: "a",
      wps_state: "scanning",
      remaing_time: 120,
      client_accessed: false,
      last_error_code: 0,
    };
    const joined = { scanning_time: 120, wps_list: [{ ...item, wps_state: "idle" }] };
    joined.wps_list[0]!.client_accessed = true;
    const sent = (client_accessed: boolean) => ({ wps_list: [{ ...item, client_accessed }] });
    expect(wpsVerifyProblem(sent(false), joined)).toBeNull();
    expect(wpsVerifyProblem(sent(true), joined)).toMatch(/does not read scanning/);
  });
});
