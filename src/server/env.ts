import { existsSync } from "node:fs";
import { z } from "zod";

// Empty strings in .env (e.g. `DECO_EMAIL=`) mean "not set".
const optionalString = z
  .string()
  .optional()
  .transform((v) => (v === undefined || v.trim() === "" ? undefined : v.trim()));

// "off" (default) or a comma-separated list of feature areas enabled after
// their Test Gate. Parsed to a list; an empty list means writes are off.
const writesAreas = z
  .string()
  .optional()
  .transform((v) =>
    (v ?? "off")
      .split(",")
      .map((s) => s.trim().toLowerCase())
      .filter((s) => s !== "" && s !== "off"),
  );

export const envSchema = z.object({
  DECO_MODE: z.enum(["fake", "live"]).default("fake"),
  DECO_WRITES: writesAreas,
  DECO_HOST: optionalString,
  DATA_DIR: z.string().trim().min(1).default("./data"),
  // Folder with the drizzle-kit migrations; copied next to the server in Docker.
  MIGRATIONS_DIR: z.string().trim().min(1).default("./drizzle"),
  HOST: z.string().trim().min(1).default("0.0.0.0"),
  PORT: z.coerce.number().int().min(1).max(65535).default(8080),
  CLIENT_DIR: z.string().trim().min(1).default("dist/client"),
  // Secrets: optional until the features that need them land. Never log them
  // (log.ts redacts them) and never return them from the API.
  DECO_EMAIL: optionalString,
  DECO_PASSWORD: optionalString,
  PANEL_PASSWORD_HASH: optionalString,
  SESSION_SECRET: optionalString,
});

export type Env = z.infer<typeof envSchema>;

export const SECRET_KEYS = [
  "DECO_EMAIL",
  "DECO_PASSWORD",
  "PANEL_PASSWORD_HASH",
  "SESSION_SECRET",
] as const satisfies readonly (keyof Env)[];

export function parseEnv(source: Record<string, string | undefined> = process.env): Env {
  return envSchema.parse(source);
}

// Load ./.env into process.env without overriding real environment variables.
export function loadDotEnv(path = ".env"): void {
  if (existsSync(path)) process.loadEnvFile(path);
}
