// Offline MAC vendor lookup over the bundled IEEE list (oui.txt, scripts/vendor-list.ts).
// Server side only: the list never goes to the browser and no MAC leaves the panel.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { macKey } from "../../../shared/mac.ts";

export const PRIVATE_ADDRESS = "Private address";

// Longest first: a MA-S or MA-M block sits inside a 24-bit prefix.
const LENGTHS = [9, 7, 6];

export function parseVendorList(text: string): Map<string, string> {
  const map = new Map<string, string>();
  for (const line of text.split("\n")) {
    const [name, prefixes] = line.split("\t");
    if (!name || !prefixes) continue;
    for (const p of prefixes.split(" ")) map.set(p.toLowerCase(), name);
  }
  return map;
}

// Null when it is not a MAC or nobody is registered for it.
export function lookupVendor(mac: string, list: ReadonlyMap<string, string>): string | null {
  const hex = macKey(mac);
  if (!/^[0-9a-f]{12}$/.test(hex)) return null;
  // Locally administered: a randomised address, so its prefix names no maker.
  if (Number.parseInt(hex.slice(0, 2), 16) & 0x02) return PRIVATE_ADDRESS;
  for (const n of LENGTHS) {
    const name = list.get(hex.slice(0, n));
    if (name !== undefined) return name;
  }
  return null;
}

let bundled: Map<string, string> | undefined;

// Read once, on first use. `vp run build:server` copies oui.txt next to the bundle.
export function vendorOf(mac: string): string | null {
  bundled ??= parseVendorList(readFileSync(join(import.meta.dirname, "oui.txt"), "utf8"));
  return lookupVendor(mac, bundled);
}
