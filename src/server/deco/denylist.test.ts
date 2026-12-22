import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vite-plus/test";
import opcodeTable from "./opcodes.json" with { type: "json" };
import {
  DeniedOpcodeError,
  ENABLED_GUARDED,
  GUARDED,
  NEVER,
  OPCODE_MAX,
  OPCODE_MIN,
  assertOpcodeAllowed,
  denyReason,
} from "./denylist.ts";
import { createLivePort } from "./port.ts";
import { mintGateTicket } from "./ticket.ts";
import { getEntry } from "./registry.ts";
import { makePeer, replyFrame } from "./tmpTestPeer.ts";
import { Transport } from "./transport.ts";

const safety = readFileSync(new URL("../../../docs/safety.md", import.meta.url), "utf8");
const section = (from: string, to: string) => {
  const start = safety.indexOf(from);
  return safety.slice(start, safety.indexOf(to, start));
};
// Opcodes named in a doc section; a range like 0x4058-0x405A expands. The
// "outside 0x4000-0x7FFF" rule row is not a list entry.
const opcodesIn = (text: string) =>
  text
    .split("\n")
    .filter((line) => !line.includes("outside"))
    .flatMap((line) =>
      [...line.matchAll(/0x([0-9A-Fa-f]{4})(?:-0x([0-9A-Fa-f]{4}))?/g)].flatMap((m) => {
        const from = parseInt(m[1]!, 16);
        const to = m[2] ? parseInt(m[2], 16) : from;
        return Array.from({ length: to - from + 1 }, (_, i) => from + i);
      }),
    );

describe("denylist", () => {
  it("covers exactly the Never rows of docs/safety.md", () => {
    const neverText = section("**Never:**", "**Guarded** (refused");
    expect(new Set(opcodesIn(neverText))).toEqual(new Set(NEVER.keys()));
    // every name appears in the doc, or under its wildcard row (QS_*, OPERATION_MODE_*, ...)
    const wildcards = [...neverText.matchAll(/([A-Z0-9_]+_)\*/g)].map((m) => m[1]!);
    for (const { name } of NEVER.values()) {
      expect(neverText.includes(name) || wildcards.some((w) => name.startsWith(w)), name).toBe(
        true,
      );
    }
  });

  it("covers exactly the Guarded list of docs/safety.md, and only IPV6_SET, WIRELESS_SET, IPV4_SET, DHCP_SET and LAN_IP_SET are enabled", () => {
    const guardedText = section("**Guarded** (refused", "Opcode numbers come from");
    expect(new Set(opcodesIn(guardedText))).toEqual(new Set(GUARDED.keys()));
    // IPV6_SET (2026-12-08), WIRELESS_SET (2026-12-09), IPV4_SET (2026-12-19),
    // DHCP_SET and LAN_IP_SET (2026-12-21)
    expect([...ENABLED_GUARDED]).toEqual([0x4007, 0x4008, 0x4005, 0x4214, 0x4212, 0x4016, 0x42e1]);
  });

  it("ENABLED_GUARDED cannot be changed at runtime", () => {
    const set = ENABLED_GUARDED as Set<number>;
    expect(() => set.add(0x4227)).toThrow(/read-only/);
    expect(() => set.delete(0x4007)).toThrow(/read-only/);
    expect(() => set.clear()).toThrow(/read-only/);
    expect(ENABLED_GUARDED.has(0x4227)).toBe(false);
    expect(ENABLED_GUARDED.has(0x4007)).toBe(true);
  });

  it("keeps the Never opcodes and the Guarded opcodes apart", () => {
    for (const op of GUARDED.keys()) expect(NEVER.has(op)).toBe(false);
  });

  it("every Never entry is in the app's opcode table under the same name", () => {
    const byValue = new Map(Object.entries(opcodeTable).map(([n, v]) => [v, n]));
    for (const [op, { name }] of NEVER) {
      expect(byValue.get(op)?.replace("TMP_APPV2_OP_", ""), name).toBe(name);
    }
  });

  it.each([...NEVER.entries()].map(([op, e]) => [op, e.name] as const))(
    "refuses never-opcode 0x%s %s",
    (op) => {
      expect(() => assertOpcodeAllowed(op)).toThrow(DeniedOpcodeError);
      expect(denyReason(op)).not.toBeNull();
    },
  );

  it("refuses everything outside 0x4000-0x7FFF, non-integers, and opcodes missing from the table", () => {
    for (const op of [
      0x0001,
      0x0002,
      0x3fff,
      0x8000,
      0x8001,
      0xbfff,
      0xc000,
      0xffff,
      -1,
      1.5,
      NaN,
    ]) {
      expect(() => assertOpcodeAllowed(op), String(op)).toThrow(DeniedOpcodeError);
    }
    const known = new Set(Object.values(opcodeTable));
    let unknown = OPCODE_MIN;
    while (known.has(unknown)) unknown++;
    expect(unknown).toBeLessThanOrEqual(OPCODE_MAX);
    expect(() => assertOpcodeAllowed(unknown)).toThrow(/opcode table/);
  });

  it("allows an ordinary read, and every table opcode that is not a Never entry", () => {
    expect(() => assertOpcodeAllowed(0x400f)).not.toThrow();
    for (const op of Object.values(opcodeTable)) {
      if (!NEVER.has(op)) expect(denyReason(op), String(op)).toBeNull();
    }
  });

  it("is enforced by Transport.request() for every Never opcode, and sends nothing", async () => {
    const peer = makePeer((p, reply) =>
      reply(replyFrame({ opcode: p.opcode, txid: p.txid, body: "{}" })),
    );
    const t = await Transport.attach(peer.stream, { minRequestGapMs: 0 });
    const sent = peer.received.length;
    for (const op of NEVER.keys()) {
      // extra flags cannot lift it: request() takes none, and a smuggled one is ignored
      await expect(
        (t.request as (o: number, b?: object, x?: object) => Promise<unknown>)(op, undefined, {
          allowUnverified: true,
        }),
      ).rejects.toBeInstanceOf(DeniedOpcodeError);
    }
    expect(peer.received.length).toBe(sent);
    t.close();
  });

  it("cannot be reached through the port even with a ticket and allowUnverified", async () => {
    const request = vi.fn();
    const port = createLivePort({ read: request, write: request });
    for (const [op, { name }] of NEVER) {
      expect(getEntry(name), name).toBeUndefined();
      await expect(
        port.write(
          name,
          { operation: "write", params: {} },
          {
            ticket: mintGateTicket({ area: "x", jobId: 1 }),
            allowUnverified: true,
          },
        ),
        name,
      ).rejects.toMatchObject({ reason: "unknown_name" });
      expect(denyReason(op)).not.toBeNull();
    }
    expect(request).not.toHaveBeenCalled();
  });
});
