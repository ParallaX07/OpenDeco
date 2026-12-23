// Client bundle: every chunk's raw and gzip size, what each screen has to download
// before it renders, and which packages make up the big chunks. vp run perf:bundle
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { build } from "vite-plus";
import { ROOT, round, save } from "./lib.ts";

type Chunk = {
  file: string;
  isEntry: boolean;
  imports: string[];
  dynamicImports: string[];
  modules: Record<string, number>;
};
const chunks: Chunk[] = [];
const outDir = mkdtempSync(join(tmpdir(), "deco-bundle-"));

await build({
  root: ROOT,
  logLevel: "warn",
  build: { outDir },
  plugins: [
    {
      name: "perf-collect",
      generateBundle(_options, bundle) {
        for (const c of Object.values(bundle)) {
          if (c.type !== "chunk") continue;
          chunks.push({
            file: c.fileName,
            isEntry: c.isEntry,
            imports: c.imports,
            dynamicImports: c.dynamicImports,
            // Bytes of each module in the chunk, before minification.
            modules: Object.fromEntries(
              Object.entries(c.modules).map(([id, m]) => [id, m.renderedLength]),
            ),
          });
        }
      },
    },
  ],
});

const size = (file: string) => {
  const buf = readFileSync(join(outDir, file));
  return { raw: buf.length, gzip: gzipSync(buf).length };
};
const byFile = new Map(chunks.map((c) => [c.file, c]));
const closure = (files: string[]) => {
  const seen = new Set<string>();
  const walk = (f: string) => {
    if (seen.has(f) || !byFile.has(f)) return;
    seen.add(f);
    byFile.get(f)!.imports.forEach(walk);
  };
  files.forEach(walk);
  return seen;
};
const total = (files: Iterable<string>) => [...files].reduce((n, f) => n + size(f).gzip, 0);

const entry = closure(chunks.filter((c) => c.isEntry).map((c) => c.file));
const routeChunks = (route: string) =>
  chunks
    .filter((c) => Object.keys(c.modules).some((id) => id.includes(`/routes/${route}.tsx`)))
    .map((c) => c.file);
const routes = readdirSync(join(ROOT, "src/client/routes"))
  .filter((f) => f.endsWith(".tsx"))
  .map((f) => f.slice(0, -4))
  .filter((r) => r !== "__root");
const screens = Object.fromEntries(
  routes.map((r) => {
    const parents = r.startsWith("_app") && r !== "_app" ? routeChunks("_app") : [];
    const all = closure([...entry, ...parents, ...routeChunks(r)]);
    return [r, { files: all.size, gzipKB: round(total(all) / 1024) }];
  }),
);

const pkg = (id: string) => {
  const at = id.lastIndexOf("node_modules/");
  if (at < 0) return "app code";
  const [a, b] = id.slice(at + 13).split("/");
  return a!.startsWith("@") ? `${a}/${b}` : a!;
};
const packages = (c: Chunk) => {
  const sum: Record<string, number> = {};
  for (const [id, n] of Object.entries(c.modules)) sum[pkg(id)] = (sum[pkg(id)] ?? 0) + n;
  return Object.entries(sum)
    .toSorted((a, b) => b[1] - a[1])
    .slice(0, 10)
    .map(([name, n]) => ({ name, renderedKB: round(n / 1024) }));
};

const assets = readdirSync(join(outDir, "assets")).map((f) => ({
  file: `assets/${f}`,
  raw: statSync(join(outDir, "assets", f)).size,
  gzip: size(`assets/${f}`).gzip,
}));
const sum = (ext: string, key: "raw" | "gzip") =>
  round(assets.filter((a) => a.file.endsWith(ext)).reduce((n, a) => n + a[key], 0) / 1024);

const result = {
  date: new Date().toISOString(),
  entry: { files: [...entry], gzipKB: round(total(entry) / 1024) },
  screens,
  totals: {
    jsChunks: chunks.length,
    jsRawKB: sum(".js", "raw"),
    jsGzipKB: sum(".js", "gzip"),
    cssRawKB: sum(".css", "raw"),
    cssGzipKB: sum(".css", "gzip"),
    fontRawKB: sum(".woff2", "raw"),
  },
  fonts: assets.filter((a) => a.file.endsWith(".woff2")),
  chunks: assets
    .filter((a) => a.file.endsWith(".js") || a.file.endsWith(".css"))
    .toSorted((a, b) => b.gzip - a.gzip),
  packages: Object.fromEntries(
    chunks.filter((c) => size(c.file).gzip > 10 * 1024).map((c) => [c.file, packages(c)]),
  ),
};
rmSync(outDir, { recursive: true, force: true });
save("bundle.json", result);
console.log("entry", result.entry.gzipKB, "KB gzip; totals", result.totals);
console.table(result.screens);
console.table(result.chunks.slice(0, 12));
console.log(JSON.stringify(result.packages));
