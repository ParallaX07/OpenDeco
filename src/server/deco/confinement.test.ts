import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it, vi } from "vite-plus/test";

// Structural safety: the only road to the router is port -> session -> transport -> frame.
// These scans fail when a new file reaches around that chain.

const SRC = join(import.meta.dirname, "..", "..");

function sources(dir = SRC): { path: string; text: string }[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const full = join(dir, e.name);
    if (e.isDirectory()) return e.name === "node_modules" ? [] : sources(full);
    if (!/\.tsx?$/.test(e.name) || /\.test\.tsx?$/.test(e.name)) return [];
    return [{ path: relative(SRC, full).replaceAll("\\", "/"), text: readFileSync(full, "utf8") }];
  });
}

const all = sources();
const where = (re: RegExp) =>
  all
    .filter((f) => re.test(f.text))
    .map((f) => f.path)
    .toSorted();

describe("scripts reach the router only through RouterPort reads", () => {
  it("no file under scripts/ mints a ticket or calls session.read / session.write", () => {
    const scripts = join(SRC, "..", "scripts");
    const offenders: string[] = [];
    const walk = (dir: string) => {
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        const full = join(dir, e.name);
        if (e.isDirectory()) walk(full);
        else if (/\.tsx?$/.test(e.name) && !/\.test\.tsx?$/.test(e.name)) {
          const text = readFileSync(full, "utf8");
          if (/\bmintGateTicket\b|\bsession\.(read|write)\(/.test(text)) {
            offenders.push(relative(scripts, full).replaceAll("\\", "/"));
          }
        }
      }
    };
    walk(scripts);
    expect(offenders).toEqual([]);
  });
});

describe("unverified reads are confined", () => {
  it("only scripts/live/sweep.ts lets `inferred` reads through", () => {
    const users = [SRC, join(SRC, "..", "scripts")]
      .flatMap((root) => sources(root))
      .filter((f) => /inferredReads\s*:\s*true/.test(f.text))
      .map((f) => f.path);
    expect(users).toEqual(["../scripts/live/sweep.ts"]);
  });
});

describe("router access is confined", () => {
  it("only session.ts imports the transport", () => {
    expect(where(/from\s+["'][^"']*\/transport(\.ts)?["']|from\s+["']\.\/transport/)).toEqual([
      "server/deco/session.ts",
    ]);
  });

  it("only transport.ts uses the frame encoders (the fake Deco and tmpTestPeer.ts are the peer side)", () => {
    expect(where(/\b(encodeBiz|encodeTmpData|encodeHeartbeat)\b/)).toEqual([
      "server/deco/fake/index.ts",
      "server/deco/frame.ts",
      "server/deco/tmpTestPeer.ts",
      "server/deco/transport.ts",
    ]);
  });

  it("only port.ts calls session.read / session.write", () => {
    expect(where(/\bsession\.(read|write)\(/)).toEqual(["server/deco/port.ts"]);
  });

  it("only ticket.ts defines the ticket mint, and nothing outside gate/ calls it", () => {
    const callers = where(/\bmintGateTicket\b/).filter(
      (p) => p !== "server/deco/ticket.ts" && !p.startsWith("server/gate/"),
    );
    expect(callers).toEqual([]);
  });

  it("nothing outside gate/ marks a ticket as state-checked", () => {
    const callers = where(/\bmarkStateChecked\b/).filter((p) => !p.startsWith("server/gate/"));
    expect(callers).toEqual([]);
  });

  it("only tdp.ts, transport.ts and the fake Deco use sockets or SSH", () => {
    expect(where(/from\s+["'](ssh2|node:dgram|node:net)["']/)).toEqual([
      "server/deco/fake/index.ts",
      "server/deco/tdp.ts",
      "server/deco/transport.ts",
    ]);
  });

  it("the fake Deco is only started by createRouter, and only ever listens on loopback", () => {
    expect(where(/fake\/index\.ts["']/)).toEqual(["server/deco/router.ts"]);
    const fake = all.find((f) => f.path === "server/deco/fake/index.ts")!.text;
    expect(fake).toContain('export const FAKE_HOST = "127.0.0.1"');
    expect(fake).not.toMatch(/0\.0\.0\.0|\blisten\(\s*\d{2,}/);
    // every bind/listen names FAKE_HOST
    const binds = fake.match(/\.(?:listen|bind)\([^)]*\)/g) ?? [];
    expect(binds.length).toBe(2);
    for (const call of binds) expect(call).toContain("FAKE_HOST");
  });
});

describe("test-only helpers stay out of production code", () => {
  it("only *.test.ts files import testing/limits (overrideLimits mutates the shared limits)", () => {
    const importers: string[] = [];
    const scan = (dir: string) => {
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        const full = join(dir, e.name);
        if (e.isDirectory()) {
          if (e.name !== "node_modules") scan(full);
        } else if (
          /\.tsx?$/.test(e.name) &&
          /testing\/limits(\.ts)?["']/.test(readFileSync(full, "utf8"))
        ) {
          importers.push(relative(SRC, full).replaceAll("\\", "/"));
        }
      }
    };
    scan(SRC);
    expect(importers.length).toBeGreaterThan(0);
    for (const path of importers) expect(path, path).toMatch(/\.test\.tsx?$/);
  });

  it("limits is frozen unless running under Vitest", async () => {
    const saved = process.env.VITEST;
    delete process.env.VITEST;
    try {
      vi.resetModules();
      const { limits } = await import("../limits.ts");
      expect(Object.isFrozen(limits)).toBe(true);
    } finally {
      process.env.VITEST = saved;
      vi.resetModules();
    }
  });
});
