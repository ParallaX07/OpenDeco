// Panel login: CSRF check, session cookie, the auth middleware and the
// /api/auth routes. The cookie holds a random token; SQLite holds only its
// keyed hash (HMAC-SHA256, keyed by SESSION_SECRET when set; the 256-bit random
// token is what makes it unguessable, the key just ties stored ids to this
// install).

import { createHmac, randomBytes } from "node:crypto";
import type { Context, Hono, MiddlewareHandler } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import {
  CSRF_HEADER,
  loginRequestSchema,
  meSchema,
  SESSION_COOKIE,
} from "../../shared/schemas/auth.ts";
import type { Db } from "../db/client.ts";
import type { Env } from "../env.ts";
import { limits } from "../limits.ts";
import { log } from "../log.ts";
import { sessionsRepo } from "../repos/sessionsRepo.ts";
import { loginGuard } from "./loginGuard.ts";
import { parseHash, verifyPassword } from "./password.ts";

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

// Routes that need no session. Everything else under /api does.
const PUBLIC = new Set([
  "GET /api/health",
  "POST /api/auth/login",
  "GET /api/auth/me",
  "POST /api/auth/logout",
]);

export type AuthDeps = { env: Env; db: Db; now: () => number };

const sessionId = (env: Env, token: string) =>
  createHmac("sha256", env.SESSION_SECRET ?? "deco-panel")
    .update(token)
    .digest("hex");

// Parses a JSON body with a shared schema; undefined when it does not fit.
export async function parseBody<T>(
  c: Context,
  schema: { safeParse(v: unknown): { success: true; data: T } | { success: false } },
): Promise<T | undefined> {
  const raw: unknown = await c.req.json().catch(() => undefined);
  const result = schema.safeParse(raw);
  return result.success ? result.data : undefined;
}

// Is there a valid session on this request? Slides the expiry forward.
export function isAuthenticated(c: Context, { env, db, now }: AuthDeps): boolean {
  const token = getCookie(c, SESSION_COOKIE);
  if (!token) return false;
  const id = sessionId(env, token);
  const row = sessionsRepo.get(db, id);
  const t = now();
  if (!row) return false;
  if (row.expiresAt <= t) {
    sessionsRepo.remove(db, id);
    return false;
  }
  if (t - row.lastSeenAt >= limits.panelSessionTouchMs) {
    const expiresAt = Math.min(
      t + limits.panelSessionIdleMs,
      row.createdAt + limits.panelSessionMaxMs,
    );
    sessionsRepo.touch(db, id, t, expiresAt);
  }
  return true;
}

// 403 unless a non-GET request carries the custom header and, when it has an
// Origin, that Origin is this host.
const csrf: MiddlewareHandler = async (c, next) => {
  if (!SAFE_METHODS.has(c.req.method)) {
    const origin = c.req.header("origin");
    const host = c.req.header("host") ?? new URL(c.req.url).host;
    let originHost: string | undefined;
    if (origin !== undefined) {
      try {
        originHost = new URL(origin).host;
      } catch {
        originHost = undefined;
      }
    }
    if (!c.req.header(CSRF_HEADER) || (origin !== undefined && originHost !== host)) {
      return c.json({ error: "forbidden" }, 403);
    }
  }
  await next();
};

export function mountAuth(app: Hono, deps: AuthDeps): void {
  const { env, db, now } = deps;

  app.use("/api/*", csrf);
  app.use("/api/*", async (c, next) => {
    if (PUBLIC.has(`${c.req.method} ${c.req.path}`) || isAuthenticated(c, deps)) return next();
    return c.json({ error: "login required" }, 401);
  });

  app.post("/api/auth/login", async (c) => {
    const hash = env.PANEL_PASSWORD_HASH;
    if (!hash) return c.json({ error: "panel password not set" }, 503);
    if (!parseHash(hash)) return c.json({ error: "panel password hash is invalid" }, 503);
    const body = await parseBody(c, loginRequestSchema);
    if (!body) return c.json({ error: "invalid request" }, 400);

    const t = now();
    const until = loginGuard.lockedUntil(db, t);
    if (until !== undefined) {
      return c.json({ error: "too many wrong passwords, try later", retryAt: until }, 429);
    }
    loginGuard.recordAttempt(db, t);
    if (!(await verifyPassword(body.password, hash))) {
      log.warn("panel login failed");
      return c.json({ error: "wrong password" }, 401);
    }
    loginGuard.reset(db);

    const token = randomBytes(32).toString("base64url");
    sessionsRepo.create(db, {
      id: sessionId(env, token),
      createdAt: t,
      expiresAt: t + limits.panelSessionIdleMs,
      lastSeenAt: t,
    });
    // Plain HTTP on the LAN, so no Secure flag; SameSite=Strict plus the CSRF header.
    setCookie(c, SESSION_COOKIE, token, {
      httpOnly: true,
      sameSite: "Strict",
      path: "/",
      maxAge: Math.floor(limits.panelSessionMaxMs / 1000),
    });
    return c.json(meSchema.parse({ authenticated: true }));
  });

  app.post("/api/auth/logout", (c) => {
    const token = getCookie(c, SESSION_COOKIE);
    if (token) sessionsRepo.remove(db, sessionId(env, token));
    deleteCookie(c, SESSION_COOKIE, { path: "/" });
    return c.json(meSchema.parse({ authenticated: false }));
  });

  app.get("/api/auth/me", (c) =>
    c.json(meSchema.parse({ authenticated: isAuthenticated(c, deps) })),
  );
}
