// Test-only helpers for the panel login: an env with a known password hash, a
// logged-in request helper, and stand-ins for the session and gate objects.
import { CSRF_HEADER, SESSION_COOKIE } from "../../shared/schemas/auth.ts";
import type { App } from "../app.ts";
import { hashPassword } from "../auth/password.ts";
import type { GateControl, SessionControl } from "../controlRoutes.ts";
import type { Db } from "../db/client.ts";
import { parseEnv } from "../env.ts";
import type { WritesStopped } from "../gate/policy.ts";
import { policyRepo } from "../gate/policy.ts";

export const PANEL_PASSWORD = "correct horse battery";
export const DECO_PASSWORD = "deco-id-pass-123";
export const DECO_EMAIL = "owner@example.com";
export const SESSION_SECRET = "sess-secret-xyz";

let hash: string | undefined;
export async function panelEnv(extra: Record<string, string> = {}) {
  hash ??= await hashPassword(PANEL_PASSWORD);
  return parseEnv({
    PANEL_PASSWORD_HASH: hash,
    DECO_PASSWORD,
    DECO_EMAIL,
    SESSION_SECRET,
    ...extra,
  });
}

export const csrf = { [CSRF_HEADER]: "1" };

// POST /api/auth/login; returns the `name=value` cookie to send back.
export async function login(app: App, password = PANEL_PASSWORD): Promise<string> {
  const res = await app.request("/api/auth/login", {
    method: "POST",
    headers: { ...csrf, "content-type": "application/json" },
    body: JSON.stringify({ password }),
  });
  const set = res.headers.get("set-cookie") ?? "";
  const m = new RegExp(`${SESSION_COOKIE}=([^;]+)`).exec(set);
  if (!m) throw new Error(`login failed: ${res.status}`);
  return `${SESSION_COOKIE}=${m[1]}`;
}

export function authed(app: App, cookie: string) {
  return (path: string, init: { method?: string; body?: unknown; signal?: AbortSignal } = {}) =>
    app.request(path, {
      method: init.method ?? "GET",
      signal: init.signal,
      headers: { cookie, ...csrf, "content-type": "application/json" },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    });
}

export function stubSession(over: Partial<SessionControl> = {}): SessionControl {
  return {
    status: () => ({
      state: "connected",
      readOnly: false,
      readOnlyReason: null,
      firmware: "1.8.2",
      retryAt: null,
      lockReason: null,
      pinnedFingerprint: "SHA256:pinned",
      seenFingerprint: null,
    }),
    releaseForApp: async () => {},
    resume: () => {},
    acceptHostKey: () => {},
    ...over,
  };
}

export function stubGate(db: Db): GateControl {
  return {
    writesStopped: () => policyRepo.stopped(db),
    clearWritesStopped: () => policyRepo.clear(db),
  };
}

export function stopWrites(db: Db, stop: WritesStopped): void {
  policyRepo.stop(db, stop);
}
