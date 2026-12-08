import { z } from "zod";

// Every non-GET /api request must send this header (CSRF defence on top of
// SameSite=Strict). Any value works; the client sends "1".
export const CSRF_HEADER = "x-deco-panel";

export const SESSION_COOKIE = "deco_panel_session";

// A password is checked, never stored; the cap only bounds the request size.
export const passwordSchema = z.string().min(1).max(1024);

// POST /api/auth/login
export const loginRequestSchema = z.object({ password: passwordSchema });

// GET /api/auth/me
export const meSchema = z.object({ authenticated: z.boolean() });
export type Me = z.infer<typeof meSchema>;
