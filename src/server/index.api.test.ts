import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";
import { healthSchema } from "../shared/schemas/health.ts";
import { createApp } from "./app.ts";
import type { Db } from "./db/client.ts";
import { makeTempDb } from "./db/testDb.ts";
import { parseEnv } from "./env.ts";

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

  it("reports the configured mode and enabled write areas, never secrets", async () => {
    const env = parseEnv({
      DECO_MODE: "live",
      DECO_WRITES: "led, ipv6",
      DECO_PASSWORD: "hunter2",
      SESSION_SECRET: "s3cret",
    });
    const res = await createApp(env, { db }).request("/api/health");
    const text = await res.text();
    expect(JSON.parse(text)).toEqual({ ok: true, decoMode: "live", writes: ["led", "ipv6"] });
    expect(text).not.toContain("hunter2");
    expect(text).not.toContain("s3cret");
  });

  it("answers unknown /api paths with a JSON 404", async () => {
    const res = await createApp(parseEnv({}), { db }).request("/api/nope");
    expect(res.status).toBe(404);
  });
});
