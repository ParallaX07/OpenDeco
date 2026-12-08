import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vite-plus/test";

// Controls come from shadcn (src/client/components/ui, added with the shadcn
// CLI or MCP). Nothing outside that folder may build its own control on
// @base-ui/react or on raw form elements.
const ROOT = import.meta.dirname;
const UI_DIR = join(ROOT, "components", "ui");

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    if (statSync(p).isDirectory()) return p === UI_DIR ? [] : files(p);
    return /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f) && !f.endsWith(".gen.ts") ? [p] : [];
  });
}

const FORBIDDEN: [string, RegExp][] = [
  ["@base-ui/react import", /from\s+["']@base-ui\/react/],
  ["raw <input type=checkbox|radio>", /<input[^>]*type=["'](checkbox|radio)["']/],
  ["raw <select>", /<select[\s>]/],
  // A raw element is fine only as the render target of a shadcn part (Item render={<button />}).
  ["raw <button> (use Button)", /(?<!render=\{)<button[\s>]/],
  ["raw <label> (use Label or FieldLabel)", /(?<!render=\{)<label[\s>]/],
  ["raw <input> (use Input or InputGroupInput)", /(?<!render=\{)<input[\s>]/],
  [
    "hand-made ARIA control role",
    /role=["'](switch|radio|radiogroup|checkbox|tab|tablist|slider|listbox|menu)["']/,
  ],
];

describe("UI controls come from shadcn", () => {
  it("no hand-rolled controls outside src/client/components/ui", () => {
    const bad: string[] = [];
    for (const f of files(ROOT)) {
      const text = readFileSync(f, "utf8");
      for (const [what, re] of FORBIDDEN) {
        if (re.test(text)) bad.push(`${relative(ROOT, f)}: ${what}`);
      }
    }
    expect(bad).toEqual([]);
  });
});
