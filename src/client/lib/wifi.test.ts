import { describe, expect, it } from "vite-plus/test";
import { clockToMinutes, escapeQr, minutesToClock, wifiQrString } from "./wifi";

describe("wifiQrString", () => {
  it("builds the standard payload", () => {
    expect(wifiQrString({ ssid: "Home", password: "hunter22!", hidden: false })).toBe(
      "WIFI:T:WPA;S:Home;P:hunter22!;H:false;;",
    );
  });
  it("escapes backslash, semicolon, comma, colon and quote", () => {
    expect(escapeQr(String.raw`a\b;c,d:e"f`)).toBe(String.raw`a\\b\;c\,d\:e\"f`);
    expect(wifiQrString({ ssid: "A;B", password: "p:w,d", hidden: true })).toBe(
      String.raw`WIFI:T:WPA;S:A\;B;P:p\:w\,d;H:true;;`,
    );
  });
  it("leaves out the password for an open network", () => {
    expect(wifiQrString({ ssid: "Open", password: "", open: true, hidden: false })).toBe(
      "WIFI:T:nopass;S:Open;H:false;;",
    );
  });
});

describe("schedule times", () => {
  it("round-trips minutes after midnight", () => {
    expect(minutesToClock(1380)).toBe("23:00");
    expect(clockToMinutes("06:30")).toBe(390);
    expect(clockToMinutes("24:00")).toBeNull();
  });
});
