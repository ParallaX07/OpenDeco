// What the Docker image adds on top of its base, measured without Docker: the built
// files and the production node_modules of this machine's install. vp run perf:image
import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import { ROOT, round, save } from "./lib.ts";

const bytes = (path: string): number => {
  const s = lstatSync(path);
  if (!s.isDirectory()) return s.size;
  return readdirSync(path)
    .filter((f) => f !== "node_modules")
    .reduce((n, f) => n + bytes(join(path, f)), 0);
};
const find = (from: string, name: string): string | undefined => {
  for (let dir = from; ; dir = dirname(dir)) {
    const at = join(dir, "node_modules", name);
    if (existsSync(at)) return realpathSync(at);
    if (dir === dirname(dir)) return undefined;
  }
};
const manifest = (dir: string) => JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
const seen = new Map<string, number>();
const walk = (dir: string) => {
  if (seen.has(dir)) return;
  seen.set(dir, bytes(dir));
  const m = manifest(dir);
  const deps = { ...m.dependencies, ...m.optionalDependencies, ...m.peerDependencies };
  for (const name of Object.keys(deps)) {
    if (m.peerDependenciesMeta?.[name]?.optional) continue;
    const at = find(dir, name);
    if (at) walk(at);
  }
};
const direct = Object.keys(manifest(ROOT).dependencies);
const roots = Object.fromEntries(
  direct.map((name) => {
    const at = find(ROOT, name)!;
    walk(at);
    return [name, round(bytes(at) / 1024 / 1024, 2)];
  }),
);
const mb = (n: number) => round(n / 1024 / 1024, 2);
const total = [...seen.values()].reduce((a, b) => a + b, 0);
const all = new Map(seen);
// The part only the client build needs: everything no server dependency reaches.
seen.clear();
for (const name of direct) {
  if (name !== "recharts" && name !== "qrcode.react") walk(find(ROOT, name)!);
}
const clientOnly = total - [...seen.values()].reduce((a, b) => a + b, 0);
const result = {
  date: new Date().toISOString(),
  prodNodeModulesMB: mb(total),
  packages: all.size,
  clientOnlyMB: mb(clientOnly),
  directMB: roots,
  largest: [...all]
    .toSorted((a, b) => b[1] - a[1])
    .slice(0, 12)
    .map(([dir, n]) => ({ name: manifest(dir).name as string, mb: mb(n) })),
  distMB: Object.fromEntries(
    ["dist/client", "dist/server", "dist/fixtures", "drizzle"].map((d) => [
      d,
      mb(bytes(join(ROOT, d))),
    ]),
  ),
  // What the built server really imports from node_modules.
  serverImports: [
    ...new Set(
      readdirSync(join(ROOT, "dist/server"))
        .filter((f) => f.endsWith(".mjs"))
        .flatMap((f) =>
          [
            ...readFileSync(join(ROOT, "dist/server", f), "utf8").matchAll(
              /(?:from |import\(|require\w*\()"([^"./][^"]*)"/g,
            ),
          ].map((m) => m[1]!),
        )
        .filter((n) => !n.startsWith("node:")),
    ),
  ],
};
save("image.json", result);
console.log(result);
