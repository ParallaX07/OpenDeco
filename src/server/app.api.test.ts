import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import { afterAll, describe, expect, it } from "vite-plus/test";
import { createApp } from "./app.ts";
import { panelEnv } from "./testing/panel.ts";

const dir = mkdtempSync(join(tmpdir(), "deco-static-"));
const script = "export const x = 1;\n".repeat(500);
mkdirSync(join(dir, "assets"));
writeFileSync(join(dir, "index.html"), "<!doctype html><title>Deco Panel</title>");
writeFileSync(join(dir, "assets", "index-abc123.js"), script);
writeFileSync(join(dir, "assets", "index-def456.js"), script);
writeFileSync(join(dir, "assets", "index-def456.js.gz"), gzipSync("prebuilt"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const app = createApp(await panelEnv(), { clientDir: dir });
const get = (path: string) => app.request(path, { headers: { "accept-encoding": "gzip" } });

describe("API replies", () => {
  it("are left uncompressed while small", async () => {
    const res = await get("/api/health");
    expect(res.headers.get("content-encoding")).toBeNull();
    expect(res.headers.get("cache-control")).toBe("no-store");
  });
});

describe("static files", () => {
  it("compresses text and lets hashed assets be kept for good", async () => {
    const res = await get("/assets/index-abc123.js");
    expect(res.headers.get("content-encoding")).toBe("gzip");
    expect(res.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
    expect(gunzipSync(Buffer.from(await res.arrayBuffer())).toString()).toBe(script);
  });

  it("sends the .gz built beside an asset", async () => {
    const res = await get("/assets/index-def456.js");
    expect(res.headers.get("content-encoding")).toBe("gzip");
    expect(res.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
    expect(res.headers.get("content-type")).toContain("javascript");
    expect(gunzipSync(Buffer.from(await res.arrayBuffer())).toString()).toBe("prebuilt");
  });

  it("makes the browser check the page every time, a missing asset included", async () => {
    for (const path of ["/", "/index.html", "/clients", "/assets/gone-123.js"]) {
      const res = await get(path);
      expect(res.headers.get("cache-control"), path).toBe("no-cache");
      expect(await res.text(), path).toContain("Deco Panel");
    }
  });
});
