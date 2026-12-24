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
  it("accepts known areas and refuses any other name", () => {
    expect(parseEnv({ DECO_WRITES: "ipv6,ipv6-firewall" }).DECO_WRITES).toEqual([
      "ipv6",
      "ipv6-firewall",
    ]);
    expect(() => parseEnv({ DECO_WRITES: "ipv6-firewalls" })).toThrow();
  });
});

describe("HOST", () => {
  it("refuses a wildcard in production", () => {
    const spellings = ["0.0.0.0", "::", "[::]", "0", "0x0", "0:0:0:0:0:0:0:0", "::0.0.0.0"];
    const mapped = ["::ffff:0.0.0.0", "[::ffff:0.0.0.0]", "::FFFF:0:0"];
    for (const HOST of [undefined, "", ...spellings, ...mapped]) {
      expect(() => parseEnv({ NODE_ENV: "production", HOST })).toThrow(/HOST: .*LAN IP/);
    }
  });
  it("accepts a LAN IP in production", () => {
    expect(parseEnv({ NODE_ENV: "production", HOST: "192.168.68.20" }).HOST).toBe("192.168.68.20");
  });
  it("keeps the 0.0.0.0 default outside production", () => {
    expect(parseEnv({}).HOST).toBe("0.0.0.0");
    expect(parseEnv({ NODE_ENV: "test", HOST: "0.0.0.0" }).HOST).toBe("0.0.0.0");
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

describe("SPEEDTEST_PROVIDER", () => {
  it("defaults to cloudflare and accepts off", () => {
    expect(parseEnv({}).SPEEDTEST_PROVIDER).toBe("cloudflare");
    expect(parseEnv({ SPEEDTEST_PROVIDER: "off" }).SPEEDTEST_PROVIDER).toBe("off");
    expect(() => parseEnv({ SPEEDTEST_PROVIDER: "ookla" })).toThrow();
  });

  // The ONU status read was removed; an older .env may still carry its settings.
  it("starts with leftover ONU_* settings, ignoring them", () => {
    const e = parseEnv({ ONU_HOST: "not-an-ip", ONU_USERNAME: "a", ONU_PASSWORD: "b" });
    expect(Object.keys(e).filter((k) => k.startsWith("ONU"))).toEqual([]);
  });
});
