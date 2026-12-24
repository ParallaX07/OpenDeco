// The classifier's newer templates (guest local access and limit, IoT): each whole template
// passes; anything mixed or extended is refused.

import { describe, expect, it } from "vite-plus/test";
import {
  GUEST_ACCESS_DIFFERS_REASON,
  GUEST_ON_REASON,
  IOT_5GHZ_REASON,
  IOT_BANDS_REASON,
  IOT_ON_REASON,
  IOT_SETUP_REASON,
} from "../../shared/schemas/wifi.ts";
import { ECO_SHAPE_GRADES, ecoShape } from "./ecoBody.ts";
import { weakShapeProblem } from "./shapeGrades.ts";
import { WIFI_SCHEDULE_SHAPE_GRADES, wifiScheduleShape } from "./wifiScheduleBody.ts";
import { wpsVerifyProblem } from "./wpsBody.ts";
import { checkWirelessState, classifyWirelessParams, wirelessUndoParams } from "./wirelessBody.ts";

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

  it("grades iot and local access as taken by the test M4", () => {
    for (const params of [both({ iot }), both({ guest: { host_isolation: false } })]) {
      expect(weakShapeProblem("WIRELESS_SET", params)).toBeNull();
    }
  });
});

describe("IoT and local access against the Deco's state", () => {
  const off = { ...iot, enable: false };
  const guest = { enable: false, host_isolation: true };
  const read = { band2_4: { iot: off, guest }, band5_1: { iot: off, guest } };
  const why = (params: unknown, snapshot: unknown = read) => {
    const r = checkWirelessState(params, snapshot);
    return r.ok ? null : r.why;
  };
  const renamed = { ...off, ssid: b64("Other") };

  it("takes what ran: both bands off with a new name, and 2.4 GHz turning on", () => {
    expect(why(both({ iot: off }))).toBeNull();
    expect(why(both({ iot: renamed }))).toBeNull();
    expect(why({ band2_4: { iot } })).toBeNull();
  });

  it("refuses 5 GHz on, and a rename with the switch", () => {
    expect(why({ band2_4: { iot: off }, band5_1: { iot } })).toBe(IOT_ON_REASON);
    expect(why(both({ iot }))).toBe(IOT_ON_REASON);
    expect(why({ band2_4: { iot: { ...iot, ssid: b64("Other") } } })).toBe(IOT_ON_REASON);
    expect(why({ band5_1: { iot } })).toMatch(/2\.4 GHz/);
  });

  it.each([{ enable_wpa3: true }, { need_set_vlan: true }, { encryption_mode: "wpa3" }])(
    "refuses a change of %j, and any write while the Deco holds it",
    (change) => {
      expect(why(both({ iot: { ...off, ...change } }))).toMatch(/only ever sent as read/);
      const holds = { ...off, ...change };
      expect(why(both({ iot: holds }), { band2_4: { iot: holds }, band5_1: { iot: holds } })).toBe(
        IOT_SETUP_REASON,
      );
    },
  );

  const bands = (low: object, high: object) => ({
    band2_4: { iot: low, guest },
    band5_1: { iot: high, guest },
  });

  it.each([
    ["5 GHz on", { ...off, enable: true }, IOT_5GHZ_REASON],
    ["another name on 5 GHz", renamed, IOT_BANDS_REASON],
    ["another password on 5 GHz", { ...off, password: b64("other-pass-1") }, IOT_BANDS_REASON],
    ["WPA3 on 5 GHz", { ...off, enable_wpa3: true }, IOT_SETUP_REASON],
  ])("refuses 2.4 GHz on with %s", (_, high, reason) => {
    expect(why({ band2_4: { iot } }, bands(off, high))).toBe(reason);
  });

  it("refuses any write while the bands hold different names", () => {
    expect(why(both({ iot: renamed }), bands(off, renamed))).toBe(IOT_BANDS_REASON);
  });

  it("only accepts a write whose undo from the snapshot the classifier takes", () => {
    const highs = [off, { ...off, enable: true }, renamed, { ...off, enable_wpa3: true }];
    for (const low of [off, iot]) {
      for (const high of highs) {
        for (const params of [both({ iot: off }), both({ iot: renamed }), { band2_4: { iot } }]) {
          const snapshot = bands(low, high);
          if (why(params, snapshot) !== null) continue;
          expect(kind(wirelessUndoParams(params, snapshot))).toBe("iot");
        }
      }
    }
  });

  it("refuses local access when the two bands differ", () => {
    const differs = {
      ...read,
      band5_1: { iot: off, guest: { ...guest, host_isolation: false } },
    };
    expect(why(both({ guest: { host_isolation: false } }), differs)).toBe(
      GUEST_ACCESS_DIFFERS_REASON,
    );
  });

  it("takes local access only while the Guest Network is off on both bands", () => {
    const params = both({ guest: { host_isolation: false } });
    expect(why(params)).toBeNull();
    for (const band of ["band2_4", "band5_1"]) {
      const on = { ...read, [band]: { iot: off, guest: { ...guest, enable: true } } };
      expect(why(params, on)).toBe(GUEST_ON_REASON);
    }
  });
});

describe("ECO Mode shapes", () => {
  const power_mode = { type: "low_power", schedule_mode: "all_day", time_begin: 1, time_end: 2 };
  const duration = { eco_mode_duration: 3 };
  const read = { enable: false, has_set_eco_mode: true, power_mode, duration };
  const body = (enable: boolean, mode: object = power_mode) => ({
    enable,
    has_set_eco_mode: true,
    power_mode: mode,
    duration,
  });

  it("takes on and off with the schedule as read", () => {
    expect(ecoShape(body(true), read)).toBe("on");
    expect(ecoShape(body(false), read)).toBe("off");
  });

  it.each([{ schedule_mode: "custom" }, { time_begin: 5 }, { time_end: 5 }])(
    "grades a change of %j as edit, on or off",
    (change) => {
      for (const enable of [true, false]) {
        expect(ecoShape(body(enable, { ...power_mode, ...change }), read)).toBe("edit");
      }
      expect(ECO_SHAPE_GRADES.edit).not.toBe("m4-verified");
    },
  );

  it("grades on over a custom time held by the Deco as edit, and the port refuses that body", () => {
    const custom = { ...power_mode, schedule_mode: "custom" };
    expect(ecoShape(body(true, custom), { ...read, power_mode: custom })).toBe("edit");
    expect(weakShapeProblem("ECO_MODE_SETTINGS_SET", body(true, custom))).toMatch(/edit is below/);
    expect(weakShapeProblem("ECO_MODE_SETTINGS_SET", body(true))).toBeNull();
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
