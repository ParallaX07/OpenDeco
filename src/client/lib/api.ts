import { CSRF_HEADER } from "@shared/schemas/auth";
import type { z } from "zod";

export class ApiError extends Error {
  status: number;
  // UTC epoch ms, set on 429 responses.
  retryAt?: number;
  constructor(status: number, message: string, retryAt?: number) {
    super(message);
    this.status = status;
    this.retryAt = retryAt;
  }
}

// main.tsx registers this: send the user to /login (router navigation).
let onUnauthorized: () => void = () => {};
export function setUnauthorizedHandler(fn: () => void): void {
  onUnauthorized = fn;
}

// `signal`: a query passes its own, so leaving a screen cancels its request.
type Init = { method?: "GET" | "POST" | "PUT"; body?: unknown; signal?: AbortSignal };

// Fetch + parse with a shared Zod schema. Non-GET requests always carry the
// CSRF header. A 401 anywhere except the login call goes to /login.
export async function api<S extends z.ZodType>(
  path: string,
  schema: S,
  { method = "GET", body, signal }: Init = {},
): Promise<z.infer<S>> {
  const headers: Record<string, string> = {};
  if (method !== "GET") headers[CSRF_HEADER] = "1";
  if (body !== undefined) headers["content-type"] = "application/json";
  const res = await fetch(path, {
    method,
    headers,
    signal,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const json: unknown = await res.json().catch(() => undefined);
  if (!res.ok) {
    const err = (json ?? {}) as { error?: unknown; retryAt?: unknown };
    if (res.status === 401 && path !== "/api/auth/login") onUnauthorized();
    throw new ApiError(
      res.status,
      typeof err.error === "string" ? err.error : `request failed (${res.status})`,
      typeof err.retryAt === "number" ? err.retryAt : undefined,
    );
  }
  return schema.parse(json);
}
