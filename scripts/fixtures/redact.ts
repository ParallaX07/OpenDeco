// Redacts router replies so they can be committed as fixtures or kept as a
// shareable snapshot export. Pure functions plus a small CLI:
//
//   node scripts/fixtures/redact.ts <probe tmp dir> [--tdp <tdp.json>] [--out <dir>]
//
// The CLI turns a probe run (tools/probe/probe-out/<run>/tmp) into
// src/server/deco/fixtures/, one file per registered read. Rules, all by key
// or by value shape so a raw live reply is handled as well as an already
// redacted probe file (running it twice changes nothing):
// - Placeholders are SEQUENTIAL per distinct value within one Redactor (one
//   run), never derived from a hash: a truncated hash of a MAC or id can be
//   brute-forced. The same input gives the same placeholder inside a run, so
//   cross-references between files stay consistent. Existing placeholders
//   (MAC-xxxxxxxx, DEC0DE..., <id ...>, documentation IPs) are renumbered the
//   same way, so re-running over old fixtures fixes them.
// - 32/40-hex ids (device_id, oem_id, ...): DEC0DE + a zero-padded counter,
//   same length and case shape.
// - MACs in any separator form: MAC-00000001, MAC-00000002, ...
// - IPv4: private LAN addresses (192.168.68.x) and netmasks stay; every other
//   address becomes 203.0.113.n (RFC 5737). IPv6 becomes 2001:db8::n.
// - Names, SSIDs and nicknames (any key matching NAME_KEY): base64 of a
//   generic name.
// - Anything under a key that looks like a password or key: "<masked>".
// - `software_ver` is kept exactly (the firmware check reads it).
//
// Plain Node: no imports beyond node: builtins, except the CLI's registry.

import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { isIP, isIPv6 } from "node:net";
import { join, resolve } from "node:path";

export const MASKED = "<masked>";
// Hashed ids start with this, so fixtures.test.ts can tell them from real ones.
export const ID_PLACEHOLDER_PREFIX = "DEC0DE";

const HEX_ID = /^[0-9a-f]{32}$|^[0-9a-f]{40}$/i;
const MAC_IN_TEXT = /\b[0-9a-f]{2}(?:[:-][0-9a-f]{2}){5}\b/gi;
const MAC_WHOLE = /^(?:[0-9a-f]{2}[:-]?){5}[0-9a-f]{2}$/i;
const MAC_PLACEHOLDER = /^MAC-[0-9a-f]{8}$/i;
const IPV4_IN_TEXT = /\b(?:\d{1,3}\.){3}\d{1,3}\b/g;
const PROBE_ID = /^<id[ -][0-9a-f]+>$/;
const SECRET_KEY = /pass|psk|key|secret|token|pin/i;
const MACLIKE_KEY = /bssid|mac/i;

// `strict` (live:sweep: VPN servers, messages, alerts, the security whitelist) is an allow-list:
// after the rules above, a string is masked unless its shape, or its key and shape together, is
// listed here. Addresses become placeholders, also inside comma-separated lists.
const STRICT_SECRET_KEY = /cert|crt|^ca$|^accounts?$|ovpn|config_file|^config$/i;
// booleans, small numbers, dates, times, dotted versions (4 octets is an address, checked first)
const STRICT_SHAPE =
  /^(?:true|false|on|off|-?\d{1,6}|\d{4}-\d{2}-\d{2}(?:[ T]\d{2}:\d{2}(?::\d{2})?Z?)?|\d{2}:\d{2}(?::\d{2})?|\d{1,3}(?:\.\d{1,3}){1,2})$/i;
// keys whose value is an enum, an opcode or a version
const STRICT_ENUM_KEY =
  /(?:^|_)(?:type|mode|status|state|protocol|role|level|band|operation|opcode|category|encryption|vendors?|region|frequency|workday|day|time|date|version|ver)$|_(?:type|category)_list$/i;
const STRICT_ENUM = /^[A-Za-z0-9_+-]{1,32}$/;
// a key that isn't a field name (someone's name, an address) is renamed
const STRICT_FIELD = /^(?:\w{1,64}|MAC-\d{8})$/;
export const MASKED_TEXT = "<text>";

// Keys whose value is typed text, matched by pattern like tools/probe. Values
// shaped like an id, MAC or placeholder under such a key (e.g. `owner`) are
// not names and take the id rules instead. Structural keys (software_ver,
// hardware_ver, device_model) match nothing here; (?<!b) keeps bssid a MAC.
const NAME_KEY = /(?<!b)ssid|name|nickname|hostname|email|owner|description/i;
type Category = "ssid" | "node" | "group" | "device" | "user";
function categoryOf(key: string): Category {
  if (/ssid/.test(key)) return "ssid";
  if (/nickname/.test(key)) return "node";
  if (/group/.test(key)) return "group";
  if (/email|user/.test(key)) return "user";
  return "device";
}

// Preset room key, e.g. "master_bedroom"; strict base64 never has "_".
const PRESET_ROOM = /^[a-z]+(?:_[a-z]+)*$/;

const GENERIC_NAME =
  /^(?:Deco-(?:Main|Guest|IoT|Home|Node-\d+)|Device-\d+|User-\d+|Item-\d+|user-\d+)$/;

const isLanIp = (ip: string) => /^192\.168\.68\.\d{1,3}$/.test(ip);
const isNetmaskLike = (ip: string) => {
  const octets = ip.split(".").map(Number);
  return (
    octets.length === 4 &&
    octets.every(
      (o, i) =>
        [255, 254, 252, 248, 240, 224, 192, 128, 0].includes(o) && o <= (octets[i - 1] ?? 255),
    )
  );
};
const MAX_PUBLIC_IPS = 253; // 203.0.113.1 .. .253

export class Redactor {
  readonly #strict: boolean;
  readonly #names = new Map<string, string>();
  readonly #counters = new Map<string, number>();
  // Distinct value -> sequence number, one map per kind of placeholder.
  readonly #seq = {
    mac: new Map<string, number>(),
    id: new Map<string, number>(),
    token: new Map<string, number>(),
    ipv4: new Map<string, number>(),
    ipv6: new Map<string, number>(),
  };

  constructor(opts: { strict?: boolean } = {}) {
    this.#strict = opts.strict ?? false;
  }

  #number(kind: "mac" | "id" | "token" | "ipv4" | "ipv6", key: string): number {
    const map = this.#seq[kind];
    let n = map.get(key);
    if (n === undefined) {
      n = map.size + 1;
      map.set(key, n);
    }
    return n;
  }

  // Redacts any JSON value. `path` is the keys down to it (used to tell the
  // main, guest and IoT SSIDs apart).
  redact(value: unknown, path: readonly string[] = []): unknown {
    if (Array.isArray(value)) return value.map((v) => this.redact(v, path));
    if (value !== null && typeof value === "object") {
      return Object.fromEntries(
        Object.entries(value).map(([k, v], i) => [
          this.#strict ? this.#field(k, i) : k,
          this.redact(v, [...path, k.toLowerCase()]),
        ]),
      );
    }
    if (typeof value !== "string" || value === "") return value;
    return this.#string(value, path);
  }

  #string(value: string, path: readonly string[]): string {
    const key = path[path.length - 1] ?? "";
    if (key === "software_ver" || key === "hardware_ver") return value;
    if (SECRET_KEY.test(key)) return MASKED;
    if (this.#strict) {
      // any key above it too: {"certificate": {"value": ...}}
      if (path.some((k) => STRICT_SECRET_KEY.test(k) || SECRET_KEY.test(k))) return MASKED;
    }
    const idLike = HEX_ID.test(value) || MAC_PLACEHOLDER.test(value) || PROBE_ID.test(value);
    if (NAME_KEY.test(key) && !idLike && !MAC_WHOLE.test(value)) {
      return this.#name(value, categoryOf(key), path);
    }
    if (MACLIKE_KEY.test(key)) return this.#mac(value);
    if (HEX_ID.test(value)) return this.#hexId(value);
    if (MAC_PLACEHOLDER.test(value) || MAC_WHOLE.test(value)) return this.#mac(value);
    if (PROBE_ID.test(value)) return `<id-${this.#number("token", value)}>`;
    if (this.#strict) return this.#allowed(value, key);
    return this.#network(value.replace(MAC_IN_TEXT, (m) => this.#mac(m)));
  }

  #field(key: string, index: number): string {
    const out = key.replace(MAC_IN_TEXT, (m) => this.#mac(m)); // some objects are keyed by MAC
    return STRICT_FIELD.test(out) ? out : `<key-${index + 1}>`;
  }

  #allowed(value: string, key: string): string {
    const parts = value.split(",").map((p) => p.trim());
    if (parts.every((p) => isIP(p.replace(/%.*$/, "").replace(/\/\d+$/, "")) !== 0))
      return parts.map((p) => this.#network(p)).join(",");
    if (STRICT_SHAPE.test(value)) return value;
    if (STRICT_ENUM_KEY.test(key) && STRICT_ENUM.test(value)) return value;
    return MASKED_TEXT;
  }

  // DEC0DE then the sequence number, zero padded: same length and case shape.
  #hexId(value: string): string {
    const n = this.#number("id", value.toLowerCase());
    const hashed = ID_PLACEHOLDER_PREFIX + String(n).padStart(value.length - 6, "0");
    return /[A-F]/.test(value) || value === value.toUpperCase()
      ? hashed.toUpperCase()
      : hashed.toLowerCase();
  }

  #mac(value: string): string {
    const key =
      MAC_PLACEHOLDER.test(value) || PROBE_ID.test(value)
        ? value.toLowerCase()
        : value.toLowerCase().replace(/[^0-9a-f]/g, "");
    return `MAC-${String(this.#number("mac", key)).padStart(8, "0")}`;
  }

  #name(value: string, category: Category, path: readonly string[]): string {
    if (this.#isGeneric(value, category)) return value;
    // M4 node nicknames are plain preset room keys ("bedroom"), not typed text:
    // keep them, so the fake sends the same shape as the real Deco.
    if (category === "node" && PRESET_ROOM.test(value)) return value;
    const cacheKey = `${category}:${value}`;
    let name = this.#names.get(cacheKey);
    if (!name) {
      name = this.#generic(category, path);
      this.#names.set(cacheKey, name);
    }
    // Typed text travels as base64; a plain username is kept plain.
    return category === "user" ? name : Buffer.from(name).toString("base64");
  }

  #isGeneric(value: string, category: Category): boolean {
    const plain = category === "user" ? value : Buffer.from(value, "base64").toString("utf8");
    return (
      GENERIC_NAME.test(plain) &&
      (category === "user" || Buffer.from(plain).toString("base64") === value)
    );
  }

  #generic(category: Category, path: readonly string[]): string {
    if (category === "ssid") {
      if (path.includes("guest")) return "Deco-Guest";
      if (path.includes("iot")) return "Deco-IoT";
      return "Deco-Main";
    }
    if (category === "group") return "Deco-Home";
    const prefix = { node: "Deco-Node", device: "Device", user: "user" }[category];
    const n = (this.#counters.get(prefix) ?? 0) + 1;
    this.#counters.set(prefix, n);
    return `${prefix}-${n}`;
  }

  // IPv4 and IPv6 inside free text or a whole value.
  #network(value: string): string {
    const bare = value.replace(/%.*$/, "").replace(/\/\d+$/, "");
    if (isIPv6(bare)) return bare === "::" || bare === "::1" ? value : this.#ipv6(bare);
    return value.replace(IPV4_IN_TEXT, (ip) => this.#ipv4(ip));
  }

  #ipv4(ip: string): string {
    if (isLanIp(ip) || isNetmaskLike(ip)) return ip;
    if (ip.split(".").some((o) => Number(o) > 255)) return ip; // not an address
    const n = this.#number("ipv4", ip);
    // ceiling: one /24 of documentation addresses; a reply with more distinct
    // public IPs than that needs another RFC 5737 block here.
    if (n > MAX_PUBLIC_IPS) throw new Error("too many distinct public IPv4 addresses to redact");
    return `203.0.113.${n}`;
  }

  #ipv6(ip: string): string {
    return `2001:db8::${this.#number("ipv6", ip.toLowerCase()).toString(16)}`;
  }
}

export function redactValue(value: unknown, redactor = new Redactor()): unknown {
  return redactor.redact(value);
}

// --- CLI: probe output -> src/server/deco/fixtures/ ---

async function cli(args: string[]): Promise<void> {
  const { REGISTRY } = await import("../../src/server/deco/registry.ts");

  const flag = (name: string) => {
    const i = args.indexOf(name);
    return i === -1 ? undefined : args[i + 1];
  };
  const tmpDir = args.find((a, i) => !a.startsWith("--") && !args[i - 1]?.startsWith("--"));
  if (!tmpDir) {
    console.error("usage: redact.ts <probe tmp dir> [--tdp <tdp.json>] [--out <dir>]");
    process.exit(2);
  }
  const out = resolve(flag("--out") ?? "src/server/deco/fixtures");
  mkdirSync(out, { recursive: true });
  const redactor = new Redactor();
  const writeJson = (file: string, value: unknown) =>
    writeFileSync(join(out, file), `${JSON.stringify(redactor.redact(value), null, 2)}\n`);

  const reads = new Map(REGISTRY.filter((e) => e.kind === "read").map((e) => [e.opcode, e]));
  const files = readdirSync(tmpDir)
    .filter((f) => /^0x[0-9a-f]{4}_.*\.json$/i.test(f))
    .toSorted();
  let written = 0;
  for (const file of files) {
    const entry = reads.get(Number.parseInt(file.slice(2, 6), 16));
    if (!entry) {
      console.log(`skipped ${file}: not a registered read`);
      continue;
    }
    const name = `0x${entry.opcode.toString(16).padStart(4, "0")}_${entry.name}.json`;
    writeJson(name, JSON.parse(readFileSync(join(tmpDir, file), "utf8")));
    written++;
  }
  const tdp = flag("--tdp");
  if (tdp && existsSync(tdp)) {
    const doc = JSON.parse(readFileSync(tdp, "utf8")) as { raw?: unknown };
    writeJson("tdp.json", doc.raw ?? doc);
  }
  console.log(`wrote ${written} fixtures to ${out}`);
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  void cli(process.argv.slice(2));
}
