import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";
import { healthSchema } from "../shared/schemas/health.ts";
import { createApp } from "./app.ts";
import type { Db } from "./db/client.ts";
import { makeTempDb } from "./db/testDb.ts";
import { parseEnv } from "./env.ts";
import { authed, login, panelEnv } from "./testing/panel.ts";

let temp: ReturnType<typeof makeTempDb>;
let db: Db;
beforeAll(() => {
  temp = makeTempDb();
  db = temp.db;
});
afterAll(() => temp.cleanup());

describe("GET /api/health", () => {
  it("defaults to fake mode with writes off", async () => {
    const app = createApp(parseEnv({}), { db });
    const res = await app.request("/api/health");
    expect(res.status).toBe(200);
    expect(healthSchema.parse(await res.json())).toEqual({
      ok: true,
      decoMode: "fake",
      writes: [],
    });
  });

  it("parses DECO_WRITES as a list of known areas, off by default", () => {
    expect(() => parseEnv({ DECO_WRITES: "toaster" })).toThrow(/DECO_WRITES/);
    expect(() => parseEnv({ DECO_WRITES: "off,led" })).toThrow(/DECO_WRITES/);
    expect(parseEnv({ DECO_WRITES: " OFF " }).DECO_WRITES).toEqual([]);
    expect(parseEnv({}).DECO_WRITES).toEqual([]);
    expect(parseEnv({ DECO_WRITES: "led, LED" }).DECO_WRITES).toEqual(["led"]);
  });

  it("answers an unhandled route error with a generic 500", async () => {
    const app = createApp(parseEnv({}), { db });
    app.get("/boom", () => {
      throw new Error("secret detail");
    });
    const res = await app.request("/boom");
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: "internal error" });
  });

  it("reports the configured mode, never secrets", async () => {
    const env = parseEnv({
      DECO_MODE: "live",
      DECO_PASSWORD: "hunter2",
      SESSION_SECRET: "s3cret",
    });
    const res = await createApp(env, { db }).request("/api/health");
    const text = await res.text();
    expect(JSON.parse(text)).toEqual({ ok: true, decoMode: "live", writes: [] });
    expect(text).not.toContain("hunter2");
    expect(text).not.toContain("s3cret");
  });

  it("answers unknown /api paths with a JSON 404", async () => {
    const app = createApp(await panelEnv(), { db });
    const res = await authed(app, await login(app))("/api/nope");
    expect(res.status).toBe(404);
    // Not logged in: nothing under /api reveals which paths exist.
    expect((await app.request("/api/nope")).status).toBe(401);
  });
});
