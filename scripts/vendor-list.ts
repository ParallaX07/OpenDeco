// Rebuilds the offline MAC vendor list (src/server/features/clients/oui.txt) from the IEEE
// public registries: MA-L (24-bit), MA-M (28-bit) and MA-S (36-bit). Run by hand:
//   vp run vendor-list                 downloads the three CSVs
//   vp run vendor-list <directory>     uses oui.csv, mam.csv, oui36.csv already there
// Build time only: the panel never contacts IEEE and no client MAC leaves it.
// Output: one line per organisation, `name<TAB>PREFIX PREFIX ...` (6, 7 or 9 hex digits).

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const SOURCES = ["oui/oui.csv", "oui28/mam.csv", "oui36/oui36.csv"];
const OUT = join(import.meta.dirname, "..", "src/server/features/clients/oui.txt");
// The registry itself (the parent of an MA-M or MA-S block) and assignees that asked to be
// hidden are not vendor names: showing neither is better than showing them.
const NOT_A_VENDOR = new Set(["IEEE Registration Authority", "Private"]);

// RFC 4180: quoted fields may hold commas, quotes ("") and line breaks.
function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (quoted) {
      if (c !== '"') field += c;
      else if (text[i + 1] === '"') field += text[++i];
      else quoted = false;
    } else if (c === '"') quoted = true;
    else if (c === ",") {
      row.push(field);
      field = "";
    } else if (c === "\n") {
      rows.push([...row, field]);
      row = [];
      field = "";
    } else if (c !== "\r") field += c;
  }
  if (field !== "" || row.length > 0) rows.push([...row, field]);
  return rows;
}

async function load(source: string, dir: string | undefined): Promise<string> {
  if (dir) return readFileSync(join(dir, source.split("/")[1]!), "utf8");
  const res = await fetch(`https://standards-oui.ieee.org/${source}`, {
    headers: { "user-agent": "Mozilla/5.0 (compatible; generic-client)" },
  });
  if (!res.ok) throw new Error(`${source}: HTTP ${res.status}`);
  return res.text();
}

const byName = new Map<string, Set<string>>();
for (const source of SOURCES) {
  const [header, ...rows] = parseCsv(await load(source, process.argv[2]));
  if (header?.[1] !== "Assignment") throw new Error(`${source}: not the expected CSV`);
  for (const [, prefix, raw] of rows) {
    const name = (raw ?? "").replace(/\s+/g, " ").trim();
    if (!prefix || !/^[0-9A-F]{6}([0-9A-F]|[0-9A-F]{3})?$/.test(prefix)) continue;
    if (!name || NOT_A_VENDOR.has(name)) continue;
    const set = byName.get(name) ?? new Set();
    byName.set(name, set.add(prefix));
  }
}
const lines = [...byName.keys()]
  .toSorted()
  .map((n) => `${n}\t${[...byName.get(n)!].toSorted().join(" ")}`);
writeFileSync(OUT, `${lines.join("\n")}\n`);
const prefixes = [...byName.values()].reduce((n, s) => n + s.size, 0);
console.log(`${lines.length} organisations, ${prefixes} prefixes written to ${OUT}`);
