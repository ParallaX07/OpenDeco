import { existsSync, readFileSync } from "node:fs";
import { parseEnv as parseDotEnv } from "node:util";
import { z } from "zod";

// Empty strings in .env (e.g. `DECO_EMAIL=`) mean "not set".
const optionalString = z
  .string()
  .optional()
  .transform((v) => (v === undefined || v.trim() === "" ? undefined : v.trim()));

// The Deco password is sent exactly as typed: no trim. Empty means unset.
const passwordString = z
  .string()
  .optional()
  .transform((v) => (v === undefined || v === "" ? undefined : v));

// No write area exists yet, so only "off" (the default) is accepted. Parsed to
// the list of enabled areas, which is empty while writes are off.
// ceiling: replace with a comma-separated list of z.enum(known areas) when the
// first write area lands and passes its Test Gate.
const writesAreas = z
  .string()
  .optional()
  .refine((v) => ["", "off"].includes((v ?? "").trim().toLowerCase()), {
    message: 'DECO_WRITES must be "off": no write area is available yet',
  })
  .transform((): string[] => []);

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
  DECO_PASSWORD: passwordString,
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
  const result = envSchema.safeParse(source);
  if (result.success) return result.data;
  const lines = result.error.issues.map((i) => `${i.path.join(".") || "env"}: ${i.message}`);
  throw new Error(`Invalid environment:\n${lines.join("\n")}`);
}

// Load ./.env into process.env without overriding real environment variables.
// DECO_MODE=live in the file is refused: live runs set it on the command line
// only, so a stray .env can never point `vp dev` or the server at the router.
export function loadDotEnv(path = ".env"): void {
  if (!existsSync(path)) return;
  if (parseDotEnv(readFileSync(path, "utf8")).DECO_MODE?.trim().toLowerCase() === "live") {
    throw new Error(
      "DECO_MODE=live must not be set in .env: put it on the command line of a live script only",
    );
  }
  process.loadEnvFile(path);
}
