import { existsSync, readFileSync } from "node:fs";
import { parseEnv as parseDotEnv } from "node:util";
import { z } from "zod";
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

// Write areas the gate knows (src/server/gate/). `led` is the first: the
// harmless canary. Add an area here only when its Test Gate has passed.
// `ipv6`: IPV6_SET m4-verified 2026-12-08 (guarded: typed word every call).
// `ipv6-firewall` stays out: its writes have not run on the M4.
// `clients` (rename, block, unblock) and `reservations`: m4-verified 2026-12-09
// (jobs 14-20); Mesh Technology and Specified Connection (Auto, or where the client is now):
// 2026-12-22 (jobs 105-110). Device type and other pins stay refused. Device Isolation: m4-verified
// (jobs 116-119): on only with an empty list, a device's flag only while the switch is on.
// `wifi`: m4-verified 2026-12-09: WIRELESS_SET (guest, main name/password, hide, 2.4 GHz band),
// Fast Roaming and Beamforming, and (2026-12-22) the guest bandwidth limit and Allow Local Access,
// both sent only while the Guest Network is off, and the IoT Network (WPA2; never 5 GHz on). Main security and the 5 GHz band stay refused per shape; the Wi-Fi
// schedule is still upstream-verified only (the gate refuses it).
// `wan`: IPV4_SET (Internet Connection -> IPv4), in ENABLED_GUARDED since 2026-12-19. Ignore
// Ping, PPPoE settings and DNS are m4-verified (jobs 52-57); MTU changes and the other types
// are refused per shape until verified.
// `mac-clone`, `wan-port`, `iptv`: the Advanced writes under Internet Connection (app-derived
// bodies, never run on any Deco): switchable, but their opcodes are not in ENABLED_GUARDED and
// every shape is below m4-verified, so the gate refuses all of it.
// `nat` (Port Forwarding, UPnP, SIP ALG) and `routes` (Static Routing): m4-verified on 2026-12-21
// (jobs 62-76), so the panel sends them once the area is enabled. `ddns` (turn-off only) stays
// `inferred`: the gate refuses it.
// `lan` (LAN IP, DHCP Server): guarded, watched writes; their opcodes are in ENABLED_GUARDED since
// 2026-12-21 (commit bdf2636) but the bodies stay graded per shape (gate/lanBody.ts), and the gate
// refuses any shape below m4-verified.
// `eco` (ECO Mode): on (all_day) and off are m4-verified (2026-12-22); a time change is refused.
// `wps` (WPS): every shape is below m4-verified and WPS_SET is not in ENABLED_GUARDED, so the
// gate refuses all of it.
// `reboot`: one satellite Deco, m4-verified (job 111, 2026-12-22), guarded with the word `reboot`
// every time; the main Deco and several at once are refused.
// `optimization` (Network Optimization): the scan is m4-read and Optimize m4-verified
// (2026-12-22), so the panel sends both once the area is enabled.
// `qos` (bandwidth): m4-verified with QoS on before and after (jobs 124-125, 2026-12-23), so the
// panel changes the rates while QoS is on; turning QoS on or off is refused (gate/qosBody.ts).
// `report` (the Monthly Report switch): `upstream-verified`, refused until a live run.
export const WRITE_AREAS = [
  "led",
  "ipv6",
  "clients",
  "reservations",
  "wifi",
  "eco",
  "wps",
  "wan",
  "mac-clone",
  "wan-port",
  "iptv",
  "nat",
  "ddns",
  "routes",
  "lan",
  "nodes",
  "reboot",
  "reboot-schedule",
  "optimization",
  "qos",
  "report",
] as const;
export type WriteArea = (typeof WRITE_AREAS)[number];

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
  if (result.success && lines.length === 0) return result.data;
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
