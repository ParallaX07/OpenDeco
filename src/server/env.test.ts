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
