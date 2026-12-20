// Stop reasons from scripts/live are shown in the panel's header: plain words only.

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vite-plus/test";
import { ipv4Down } from "../../../scripts/live/lib/ipv4State.ts";

describe("ipv4Down", () => {
  it("names the state in words, without the address", () => {
    const text = ipv4Down("after the step", {
      dial_status: "connected",
      inet_status: "offline",
      ip: "100.64.0.10",
    } as never);
    expect(text).toBe("IPv4 was offline after the step (link connected, internet offline)");
    expect(text).not.toMatch(/100\.64|[{}"]/);
  });

  it("never echoes a value that is not a plain word", () => {
    expect(ipv4Down("now", { dial_status: '{"x":1}', inet_status: 3 })).toBe(
      "IPv4 was offline now (link unknown, internet unknown)",
    );
  });
});

// A stop reason is shown in the panel's header: never raw JSON (it leaked the WAN IP).
describe("stop reasons in scripts/live", () => {
  it("never JSON.stringify a stop() / policyRepo.stop / problem reason", () => {
    const root = join(import.meta.dirname, "../../../scripts/live");
    const files = [
      ...readdirSync(root)
        .filter((f) => f.endsWith(".ts"))
        .map((f) => join(root, f)),
      ...readdirSync(join(root, "lib"))
        .filter((f) => f.endsWith(".ts"))
        .map((f) => join(root, "lib", f)),
    ].filter((f) => !f.endsWith(".test.ts"));
    const bad: string[] = [];
    for (const file of files) {
      const lines = readFileSync(file, "utf8").split("\n");
      lines.forEach((line, i) => {
        if (
          /(\bstop\(|policyRepo\.stop\(|\.problem\s*=|stopWrites\()/.test(line) &&
          line.includes("JSON.stringify")
        ) {
          bad.push(`${file}:${i + 1}`);
        }
      });
    }
    expect(bad).toEqual([]);
  });
});
