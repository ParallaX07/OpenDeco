import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vite-plus/test";

// Structural safety: the only road to the router is port -> session -> transport -> frame.
// These scans fail when a new file reaches around that chain.

const SRC = join(import.meta.dirname, "..", "..");

function sources(dir = SRC): { path: string; text: string }[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const full = join(dir, e.name);
    if (e.isDirectory()) return e.name === "node_modules" ? [] : sources(full);
    if (!/\.tsx?$/.test(e.name) || /\.test\.tsx?$/.test(e.name)) return [];
    return [{ path: relative(SRC, full), text: readFileSync(full, "utf8") }];
  });
}

const all = sources();
const where = (re: RegExp) =>
  all
    .filter((f) => re.test(f.text))
    .map((f) => f.path)
    .toSorted();

describe("router access is confined", () => {
  it("only session.ts imports the transport", () => {
    expect(where(/from\s+["'][^"']*\/transport(\.ts)?["']|from\s+["']\.\/transport/)).toEqual([
      "server/deco/session.ts",
    ]);
  });

  it("only transport.ts uses the frame encoders (tmpTestPeer.ts is test support)", () => {
    expect(where(/\b(encodeBiz|encodeTmpData|encodeHeartbeat)\b/)).toEqual([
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

  it("only tdp.ts and transport.ts open sockets or SSH", () => {
    expect(where(/from\s+["'](ssh2|node:dgram|node:net)["']/)).toEqual([
      "server/deco/tdp.ts",
      "server/deco/transport.ts",
    ]);
  });
});
