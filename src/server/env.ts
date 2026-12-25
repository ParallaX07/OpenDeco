import { existsSync, readFileSync } from "node:fs";
import { parseEnv as parseDotEnv } from "node:util";
import { z } from "zod";
import { WRITE_AREAS, type WriteArea } from "../shared/writeAreas.ts";
import { isHostname, isIpv4, isIpv6 } from "../shared/probeTarget.ts";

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

// DECO_WRITES: "off" (the default, or empty) or a comma-separated list of
// areas, e.g. "led". Parsed to the list of enabled areas. Never "all".
// ceiling: an area is switched on by name only, so a new feature can never be
// enabled by a stale value; revisit only if per-area switches get unwieldy.
const writesAreas = z
  .string()
  .optional()
  .transform((v) => {
    const names = (v ?? "")
      .split(",")
      .map((n) => n.trim().toLowerCase())
      .filter((n) => n !== "");
    return names.length === 1 && names[0] === "off" ? [] : names;
  })
  .pipe(z.array(z.enum(WRITE_AREAS)))
  .transform((areas): WriteArea[] => [...new Set(areas)]);

// Network Diagnostics targets (panel-host checks, never TP-Link hosts): a comma list
// of literals that must all pass `ok`. Empty or unset means the default.
const targetList = (def: string, ok: (v: string) => boolean, what: string) =>
  z
    .string()
    .optional()
    .transform((v) => (v === undefined || v.trim() === "" ? def : v))
    .transform((v) =>
      v
        .split(",")
        .map((t) => t.trim())
        .filter((t) => t !== ""),
    )
    .refine((list) => list.length > 0 && list.every(ok), `must be a comma list of ${what}`);

export const envSchema = z.object({
  DECO_MODE: z.enum(["fake", "live"]).default("fake"),
  DECO_WRITES: writesAreas,
  // Which Deco the setup asked about when DECO_WRITES was chosen. Unset: written by hand.
  DECO_WRITES_FOR: optionalString.pipe(z.enum(["demo", "live"]).optional()),
  DECO_HOST: optionalString,
  DATA_DIR: z.string().trim().min(1).default("./data"),
  // Folder with the drizzle-kit migrations; copied next to the server in Docker.
  MIGRATIONS_DIR: z.string().trim().min(1).default("./drizzle"),
  HOST: z.string().trim().min(1, "is empty; set it to the panel host's LAN IP").default("0.0.0.0"),
  PORT: z.coerce.number().int().min(1).max(65535).default(47780),
  CLIENT_DIR: z.string().trim().min(1).default("dist/client"),
  // Secrets: optional until the features that need them land. Never log them
  // (log.ts redacts them) and never return them from the API.
  DECO_EMAIL: optionalString,
  DECO_PASSWORD: passwordString,
  PANEL_PASSWORD_HASH: optionalString,
  SESSION_SECRET: optionalString,
  // Speed Test provider: Cloudflare, or off (no route, nothing sent).
  SPEEDTEST_PROVIDER: z.enum(["cloudflare", "off"]).default("cloudflare"),
  // Network Diagnostics public targets. The first IPv4 one is also the "direct" DNS resolver.
  DIAG_PUBLIC_V4: targetList("1.1.1.1,8.8.8.8", isIpv4, "IPv4 addresses"),
  DIAG_PUBLIC_V6: targetList("2606:4700:4700::1111", isIpv6, "IPv6 addresses"),
  // Name looked up for the DNS layer (never a TP-Link host).
  DIAG_DNS_NAME: z
    .string()
    .optional()
    .transform((v) => v?.trim() || "example.com")
    .refine(isHostname, "must be a host name (not a TP-Link host)"),
});

export type Env = z.infer<typeof envSchema>;

export const SECRET_KEYS = [
  "DECO_EMAIL",
  "DECO_PASSWORD",
  "PANEL_PASSWORD_HASH",
  "SESSION_SECRET",
] as const satisfies readonly (keyof Env)[];

export const demoWritesOnLive = (env: Pick<Env, "DECO_MODE" | "DECO_WRITES_FOR">): boolean =>
  env.DECO_MODE === "live" && env.DECO_WRITES_FOR === "demo";

export function parseEnv(source: Record<string, string | undefined> = process.env): Env {
  const result = envSchema.safeParse(source);
  const lines = result.success
    ? []
    : result.error.issues.map((i) => `${i.path.join(".") || "env"}: ${i.message}`);
  // Production binds to one interface only: every wildcard spelling is refused.
  if (result.success && source.NODE_ENV === "production" && isWildcard(result.data.HOST)) {
    lines.push(
      `HOST: ${result.data.HOST} listens on every interface; set HOST to the panel host's LAN IP`,
    );
  }
  if (result.success && lines.length === 0) {
    const env = result.data;
    // What was allowed on the demo was never allowed on the real Deco.
    return demoWritesOnLive(env) ? { ...env, DECO_WRITES: [] } : env;
  }
  throw new Error(`Invalid environment:\n${lines.join("\n")}`);
}

// Any spelling of the all-zero address: "0", "0x0", "::", "[::ffff:0.0.0.0]"...
function isWildcard(host: string): boolean {
  const bare = host.replace(/^\[|\]$/g, "").replace(/%.*$/, "");
  try {
    const { hostname } = new URL(`http://${bare.includes(":") ? `[${bare}]` : bare}`);
    return ["0.0.0.0", "[::]", "[::ffff:0:0]"].includes(hostname);
  } catch {
    return false; // not an address: listen() fails on it
  }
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
