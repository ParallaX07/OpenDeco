import { afterAll, beforeEach, describe, expect, it } from "vite-plus/test";
import { meSchema, SESSION_COOKIE } from "../../shared/schemas/auth.ts";
import { createApp } from "../app.ts";
import { makeTempDb } from "../db/testDb.ts";
import { parseEnv } from "../env.ts";
import { limits } from "../limits.ts";
import { sessionsRepo } from "../repos/sessionsRepo.ts";
import {
  authed,
  csrf,
  login,
  PANEL_PASSWORD,
  panelEnv,
  stubGate,
  stubSession,
} from "../testing/panel.ts";
import { hashPassword, parseHash, verifyPassword } from "./password.ts";

const t = makeTempDb();
afterAll(() => t.cleanup());
beforeEach(() => {
  t.db.$client.exec("DELETE FROM sessions; DELETE FROM app_settings;");
});

async function mk(now?: () => number, extra: Record<string, string> = {}) {
  return createApp(await panelEnv(extra), {
    db: t.db,
    session: stubSession(),
    gate: stubGate(t.db),
    now,
  });
}

const post = (app: Awaited<ReturnType<typeof mk>>, path: string, body: unknown, h = csrf) =>
  app.request(path, {
    method: "POST",
    headers: { ...h, "content-type": "application/json" },
    body: JSON.stringify(body),
  });

describe("password hash", () => {
  it("round-trips, rejects a wrong password and a malformed hash", async () => {
    const h = await hashPassword("pw");
    expect(h).toMatch(/^scrypt:\d+:\d+:\d+:[\w-]+:[\w-]+$/);
    expect(h).not.toContain("$");
    expect(parseHash(h)).toBeDefined();
    expect(await verifyPassword("pw", h)).toBe(true);
    expect(await verifyPassword("pw2", h)).toBe(false);
    expect(await verifyPassword("pw", "nonsense")).toBe(false);
    expect(await verifyPassword("pw", "scrypt:3:8:1:aa:bb")).toBe(false);
  });
});

describe("login", () => {
  it("sets an HttpOnly SameSite=Strict cookie, not Secure, and me reports it", async () => {
    const app = await mk();
    const res = await post(app, "/api/auth/login", { password: PANEL_PASSWORD });
    expect(res.status).toBe(200);
    const cookie = res.headers.get("set-cookie") ?? "";
    expect(cookie).toContain(`${SESSION_COOKIE}=`);
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/SameSite=Strict/i);
    expect(cookie).toMatch(/Path=\//i);
    expect(cookie).not.toMatch(/Secure/i);

    const token = /=([^;]+)/.exec(cookie)![1]!;
    const me = await app.request("/api/auth/me", {
      headers: { cookie: `${SESSION_COOKIE}=${token}` },
    });
    expect(meSchema.parse(await me.json())).toEqual({ authenticated: true });
    // Only a hash of the token is stored.
    const stored = t.db.$client.prepare("SELECT id FROM sessions").all() as { id: string }[];
    expect(stored).toHaveLength(1);
    expect(stored[0]!.id).not.toContain(token);
  });

  it("refuses a wrong password and answers me as unauthenticated", async () => {
    const app = await mk();
    const res = await post(app, "/api/auth/login", { password: "nope" });
    expect(res.status).toBe(401);
    expect(res.headers.get("set-cookie")).toBeNull();
    const me = await app.request("/api/auth/me");
    expect(meSchema.parse(await me.json())).toEqual({ authenticated: false });
  });

  it("says so when PANEL_PASSWORD_HASH is unset, and serves nothing else", async () => {
    const app = createApp(parseEnv({}), { db: t.db, session: stubSession(), gate: stubGate(t.db) });
    const res = await post(app, "/api/auth/login", { password: "x" });
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: "panel password not set" });
    expect((await app.request("/api/status")).status).toBe(401);
    expect((await app.request("/api/health")).status).toBe(200);
  });

  it("logout removes the session", async () => {
    const app = await mk();
    const cookie = await login(app);
    const api = authed(app, cookie);
    expect((await api("/api/status")).status).toBe(200);
    expect((await api("/api/auth/logout", { method: "POST" })).status).toBe(200);
    expect((await api("/api/status")).status).toBe(401);
  });

  it("locks logins after repeated failures, even with the right password, across a new app", async () => {
    let clock = 1_000_000;
    const app = await mk(() => clock);
    for (let i = 0; i < limits.panelLoginMaxFailures; i++) {
      expect((await post(app, "/api/auth/login", { password: "bad" })).status).toBe(401);
    }
    const locked = await post(app, "/api/auth/login", { password: PANEL_PASSWORD });
    expect(locked.status).toBe(429);
    expect(locked.headers.get("set-cookie")).toBeNull();
    // A new app on the same DB (a restart) is still locked.
    const again = await mk(() => clock);
    expect((await post(again, "/api/auth/login", { password: PANEL_PASSWORD })).status).toBe(429);
    clock += limits.panelLoginCooldownMs + 1;
    expect((await post(again, "/api/auth/login", { password: PANEL_PASSWORD })).status).toBe(200);
  });
});

describe("protection", () => {
  it.each([
    ["GET", "/api/status"],
    ["GET", "/api/jobs/1"],
    ["GET", "/api/audit"],
    ["GET", "/api/nope"],
    ["POST", "/api/session/release"],
    ["POST", "/api/session/resume"],
    ["POST", "/api/session/unlock-login"],
    ["POST", "/api/session/accept-host-key"],
    ["POST", "/api/gate/clear-writes-stopped"],
  ])("%s %s needs a login", async (method, path) => {
    const app = await mk();
    const res = await app.request(path, { method, headers: csrf });
    expect(res.status).toBe(401);
  });

  it("refuses a non-GET without the custom header, or with a foreign Origin", async () => {
    const app = await mk();
    const cookie = await login(app);
    const body = JSON.stringify({ password: "x" });
    const noHeader = await app.request("/api/session/resume", {
      method: "POST",
      headers: { cookie },
    });
    expect(noHeader.status).toBe(403);
    const loginNoHeader = await app.request("/api/auth/login", { method: "POST", body });
    expect(loginNoHeader.status).toBe(403);
    const evil = await app.request("http://panel.lan/api/session/resume", {
      method: "POST",
      headers: { cookie, ...csrf, origin: "http://evil.example", host: "panel.lan" },
    });
    expect(evil.status).toBe(403);
    const same = await app.request("http://panel.lan/api/session/resume", {
      method: "POST",
      headers: { cookie, ...csrf, origin: "http://panel.lan", host: "panel.lan" },
    });
    expect(same.status).toBe(200);
  });

  it("refuses an expired session and slides a live one", async () => {
    let clock = 1_000_000;
    const app = await mk(() => clock);
    const cookie = await login(app);
    const api = authed(app, cookie);
    const idle = limits.panelSessionIdleMs;
    clock += idle - 1;
    expect((await api("/api/status")).status).toBe(200);
    // The use above pushed the expiry out, so the original expiry passes safely.
    clock += idle - 1;
    expect((await api("/api/status")).status).toBe(200);
    clock += idle + 1;
    expect((await api("/api/status")).status).toBe(401);
    expect(t.db.$client.prepare("SELECT count(*) AS n FROM sessions").get()).toEqual({ n: 0 });
  });

  it("never lets a session outlive the absolute cap", async () => {
    let clock = 1_000_000;
    const app = await mk(() => clock);
    const cookie = await login(app);
    const api = authed(app, cookie);
    const step = limits.panelSessionIdleMs - 1;
    for (let spent = 0; spent + step < limits.panelSessionMaxMs; spent += step) {
      clock += step;
      expect((await api("/api/status")).status).toBe(200);
    }
    clock += limits.panelSessionMaxMs;
    expect((await api("/api/status")).status).toBe(401);
    expect(sessionsRepo.get(t.db, "x")).toBeUndefined();
  });
});
