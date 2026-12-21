import { describe, expect, it } from "vite-plus/test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadDotEnv, parseEnv } from "./env.ts";

describe("DECO_PASSWORD", () => {
  it("is kept exactly as typed, spaces included", () => {
    expect(parseEnv({ DECO_PASSWORD: "  pa ss  " }).DECO_PASSWORD).toBe("  pa ss  ");
  });
  it("is unset when empty or missing", () => {
    expect(parseEnv({ DECO_PASSWORD: "" }).DECO_PASSWORD).toBeUndefined();
    expect(parseEnv({}).DECO_PASSWORD).toBeUndefined();
  });
  it("still trims the other optional vars", () => {
    expect(parseEnv({ DECO_EMAIL: " a@b.c " }).DECO_EMAIL).toBe("a@b.c");
  });
});

describe("loadDotEnv", () => {
  it("refuses DECO_MODE=live in the file", () => {
    const file = join(mkdtempSync(join(tmpdir(), "deco-env-")), ".env");
    writeFileSync(file, "DECO_HOST=192.168.68.1\nDECO_MODE=live\n");
    expect(() => loadDotEnv(file)).toThrow(/DECO_MODE=live must not be set in .env/);
  });
});

describe("DECO_WRITES", () => {
  it("accepts ipv6 and refuses ipv6-firewall, whose writes have not run on the M4", () => {
    expect(parseEnv({ DECO_WRITES: "ipv6" }).DECO_WRITES).toEqual(["ipv6"]);
    expect(() => parseEnv({ DECO_WRITES: "ipv6-firewall" })).toThrow();
  });
});

describe("PORT", () => {
  it("defaults to 47780, not the commonly taken 8080", () => {
    expect(parseEnv({}).PORT).toBe(47780);
  });
});

describe("DIAG_* targets", () => {
  it("default to public anycast resolvers and example.com", () => {
    const e = parseEnv({});
    expect(e.DIAG_PUBLIC_V4).toEqual(["1.1.1.1", "8.8.8.8"]);
    expect(e.DIAG_PUBLIC_V6).toEqual(["2606:4700:4700::1111"]);
    expect(e.DIAG_DNS_NAME).toBe("example.com");
  });

  it("take lists, and refuse options, junk and TP-Link hosts", () => {
    expect(parseEnv({ DIAG_PUBLIC_V4: "9.9.9.9, 1.0.0.1" }).DIAG_PUBLIC_V4).toEqual([
      "9.9.9.9",
      "1.0.0.1",
    ]);
    for (const bad of ["-f", "1.1.1.1;ls", "example.com"]) {
      expect(() => parseEnv({ DIAG_PUBLIC_V4: bad })).toThrow(/DIAG_PUBLIC_V4/);
    }
    expect(() => parseEnv({ DIAG_PUBLIC_V6: "1.1.1.1" })).toThrow(/DIAG_PUBLIC_V6/);
    expect(() => parseEnv({ DIAG_DNS_NAME: "www.tp-link.com" })).toThrow(/DIAG_DNS_NAME/);
  });
});

describe("SPEEDTEST_PROVIDER and the ONU settings", () => {
  it("default to cloudflare and no ONU", () => {
    const e = parseEnv({});
    expect(e.SPEEDTEST_PROVIDER).toBe("cloudflare");
    expect([e.ONU_HOST, e.ONU_USERNAME, e.ONU_PASSWORD]).toEqual([undefined, undefined, undefined]);
  });
  it("accept off, and an IPv4 ONU_HOST only", () => {
    expect(parseEnv({ SPEEDTEST_PROVIDER: "off" }).SPEEDTEST_PROVIDER).toBe("off");
    expect(() => parseEnv({ SPEEDTEST_PROVIDER: "ookla" })).toThrow();
    expect(parseEnv({ ONU_HOST: "192.168.100.1" }).ONU_HOST).toBe("192.168.100.1");
    expect(() => parseEnv({ ONU_HOST: "onu.example.com" })).toThrow();
    expect(parseEnv({ ONU_HOST: "" }).ONU_HOST).toBeUndefined();
    // Leading zeros are ambiguous (octal in some parsers): refused.
    expect(() => parseEnv({ ONU_HOST: "192.168.100.01" })).toThrow();
    expect(() => parseEnv({ ONU_HOST: "010.0.0.1" })).toThrow();
  });
});
