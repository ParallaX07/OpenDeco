import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vite-plus/test";
import {
  guestRequestSchema,
  mainRequestSchema,
  wirelessReadSchema,
} from "../../../shared/schemas/wifi.ts";
import { FIXTURES_DIR } from "../../deco/fake/fixtures.ts";
import { classifyWirelessParams } from "../../gate/wirelessBody.ts";
import { buildGuestBody, buildMainBody, buildScheduleBody } from "./body.ts";

const READ = wirelessReadSchema.parse(
  JSON.parse(readFileSync(join(FIXTURES_DIR, "0x4009_WIRELESS_GET.json"), "utf8")),
);
const b64 = (s: string) => Buffer.from(s).toString("base64");
const guest = (v: object) => buildGuestBody(guestRequestSchema.parse(v), READ);
const BOTH_ON = structuredClone(READ) as any;
BOTH_ON.band2_4.host.enable = true;
for (const b of ["band2_4", "band5_1"]) BOTH_ON[b].host.password = b64("password-1");
const main = (v: object) => mainRequestSchema.parse({ confirm: "wifi", ...v });

describe("buildGuestBody", () => {
  it("never emits the full object or a host key: only the guest delta on both bands", () => {
    for (const req of [
      { enabled: true },
      { ssid: "Visitors" },
      { security: "wpa2", password: "guest-pass-1" },
      { security: "none" },
      { durationSeconds: 14400 },
    ]) {
      const r = guest(req);
      if (!r.ok) throw new Error(r.why);
      const params = r.body.params as Record<string, Record<string, unknown>>;
      expect(Object.keys(params).sort()).toEqual(["band2_4", "band5_1"]);
      for (const band of Object.values(params)) expect(Object.keys(band)).toEqual(["guest"]);
      expect(JSON.stringify(params)).not.toMatch(/host|radio|backhaul|iot|bandwidth_limit/);
      expect(classifyWirelessParams(params)).toMatchObject({ kind: "guest" });
    }
  });

  it("the toggle is the verified delta; text is base64; the duration is an int", () => {
    expect(guest({ enabled: true })).toEqual({
      ok: true,
      body: {
        operation: "set",
        params: { band2_4: { guest: { enable: true } }, band5_1: { guest: { enable: true } } },
      },
    });
    const r = guest({ ssid: "Visitors", durationSeconds: 3600 });
    expect(r).toMatchObject({ ok: true });
    if (r.ok) {
      expect(r.body.params).toMatchObject({
        band2_4: { guest: { ssid: b64("Visitors"), access_duration: 3600 } },
      });
    }
  });

  it("opening a network sends an empty password; securing it needs one", () => {
    expect(guest({ security: "none" })).toMatchObject({
      ok: true,
      body: { params: { band5_1: { guest: { encryption_mode: "none", password: "" } } } },
    });
    expect(guest({ security: "wpa2" })).toMatchObject({ ok: false });
    // the fixture's guest network is open: a bare password is refused
    expect(guest({ password: "guest-pass-1" })).toMatchObject({ ok: false });
  });

  it("refuses a key the Deco does not report", () => {
    const lean = structuredClone(READ) as any;
    delete lean.band5_1.guest.access_duration;
    expect(buildGuestBody(guestRequestSchema.parse({ durationSeconds: 3600 }), lean).ok).toBe(
      false,
    );
  });
});

describe("request schemas", () => {
  it("validate names and passwords like the router", () => {
    expect(guestRequestSchema.safeParse({ ssid: "" }).success).toBe(false);
    expect(guestRequestSchema.safeParse({ ssid: "x".repeat(33) }).success).toBe(false);
    expect(guestRequestSchema.safeParse({ security: "wpa2", password: "short" }).success).toBe(
      false,
    );
    expect(guestRequestSchema.safeParse({ enabled: true, ssid: "a" }).success).toBe(false);
    expect(guestRequestSchema.safeParse({ durationSeconds: 5 }).success).toBe(false);
    expect(guestRequestSchema.safeParse({}).success).toBe(false);
    expect(mainRequestSchema.safeParse({ confirm: "wifi" }).success).toBe(false);
    expect(mainRequestSchema.safeParse({ band: "band5_1", confirm: "wifi" }).success).toBe(false);
  });
});

describe("buildMainBody", () => {
  it("sends the 5-key host object per band, each band keeping its own enable", () => {
    const r = buildMainBody(main({ ssid: "Home2" }), BOTH_ON);
    if (!r.ok) throw new Error(r.why);
    const p = r.body.params as any;
    expect(Object.keys(p.band2_4.host).sort()).toEqual([
      "enable",
      "enable_hide_ssid",
      "encryption_mode",
      "password",
      "ssid",
    ]);
    expect(p.band2_4.host.ssid).toBe(b64("Home2"));
    expect(p.band5_1.host.enable).toBe(true);
    expect(classifyWirelessParams(p)).toEqual({ kind: "main" });
  });

  it("a Band toggle sends one band, and never leaves both off", () => {
    const on = buildMainBody(main({ band: "band2_4", bandEnabled: true }), READ);
    expect(on).toMatchObject({ ok: true });
    if (on.ok) expect(Object.keys(on.body.params)).toEqual(["band2_4"]);
    // the fixture has 2.4 GHz off: turning 5 GHz off would leave none
    expect(buildMainBody(main({ band: "band5_1", bandEnabled: false }), READ)).toMatchObject({
      ok: false,
    });
    // a 5 GHz toggle is refused whatever the state: it carries the mesh backhaul, never tested
    for (const bandEnabled of [true, false]) {
      expect(buildMainBody(main({ band: "band5_1", bandEnabled }), READ)).toMatchObject({
        ok: false,
        why: expect.stringMatching(/5 GHz/),
      });
    }
  });
});

describe("buildScheduleBody", () => {
  it("sends all 5 keys, minutes as ints", () => {
    const read = {
      has_set_wifi_schedule: false,
      enable: false,
      time_begin: 0,
      time_end: 420,
      enable_band2_4: false,
    };
    expect(
      buildScheduleBody(
        { enabled: true, timeBegin: 60, timeEnd: 360, keep24GhzOn: true, confirm: "wifi" },
        read,
      ),
    ).toEqual({
      ok: true,
      body: {
        operation: "set",
        params: {
          has_set_wifi_schedule: true,
          enable: true,
          time_begin: 60,
          time_end: 360,
          enable_band2_4: true,
        },
      },
    });
    expect(
      buildScheduleBody(
        { enabled: true, timeBegin: 1, timeEnd: 2, keep24GhzOn: false, confirm: "wifi" },
        {},
      ).ok,
    ).toBe(false);
  });
});
