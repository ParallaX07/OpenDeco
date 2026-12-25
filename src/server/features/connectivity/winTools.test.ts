import { describe, expect, it } from "vite-plus/test";
import { limits } from "../../limits.ts";
import { createSystemProbe } from "./probe.ts";
import { parseTracert, parseWinPing, parseWinReplies, winToolPath } from "./winTools.ts";

const stats = (lines: string[]) =>
  [
    "",
    "Pinging 203.0.113.7 with 32 bytes of data:",
    ...lines,
    "",
    "Ping statistics for 203.0.113.7:",
    "    Packets: Sent = 4, Received = 3, Lost = 1 (25% loss),",
    "Approximate round trip times in milli-seconds:",
    "    Minimum = 0ms, Maximum = 14ms, Average = 5ms",
  ].join("\r\n");

describe("parseWinPing", () => {
  it("reads English, German, French and garbled Cyrillic replies the same way", () => {
    for (const reply of [
      "Reply from 203.0.113.7: bytes=32 time=14ms TTL=57",
      "Antwort von 203.0.113.7: Bytes=32 Zeit=14ms TTL=57",
      "R\u00e9ponse de 203.0.113.7 : octets=32 temps=14 ms TTL=57",
      "\u0422\u0443\u0442 203.0.113.7: \ufffd\ufffd\ufffd=32 \ufffd\ufffd\ufffd\ufffd\ufffd=14\ufffd\ufffd TTL=57",
    ]) {
      expect(parseWinReplies(reply), reply).toEqual([14]);
    }
  });

  it("counts sub-millisecond replies and IPv6 lines (no bytes, no TTL, trailing space)", () => {
    expect(parseWinReplies("Reply from ::1: time<1ms \r\n")).toEqual([0.5]);
    expect(parseWinReplies("Reply from 127.0.0.1: bytes=32 time<1ms TTL=128")).toEqual([0.5]);
  });

  it("takes loss and rtt from the reply lines, not the indented statistics", () => {
    const out = stats([
      "Reply from 203.0.113.7: bytes=32 time=14ms TTL=57",
      "Request timed out.",
      "Reply from 203.0.113.7: bytes=32 time=2ms TTL=57",
      "Reply from 203.0.113.7: bytes=32 time<1ms TTL=57",
    ]);
    expect(parseWinPing(out, 4)).toMatchObject({
      status: "ok",
      sent: 4,
      received: 3,
      lossPct: 25,
      rttMinMs: 0.5,
      rttMaxMs: 14,
      tooBig: false,
      noRoute: false,
    });
    expect(parseWinPing(out, 4).rttAvgMs).toBeCloseTo(5.5);
  });

  it("unreachable, TTL expired and timeouts are not replies, whatever the exit code", () => {
    const out = stats([
      "Reply from 192.168.1.5: Destination host unreachable.",
      "Reply from 192.168.1.5: TTL expired in transit.",
      "Request timed out.",
      "Zeit\u00fcberschreitung der Anforderung.",
    ]);
    expect(parseWinPing(out, 4)).toMatchObject({ received: 0, lossPct: 100, rttAvgMs: null });
  });

  it("flags don't-fragment and no-route text", () => {
    expect(parseWinPing("Packet needs to be fragmented but DF set.", 1)).toMatchObject({
      tooBig: true,
      received: 0,
    });
    expect(parseWinPing("PING: transmit failed. General failure.", 1).noRoute).toBe(true);
    expect(parseWinPing("Destination net unreachable.", 1).noRoute).toBe(true);
  });
});

describe("parseTracert", () => {
  const OUT = [
    "",
    "Tracing route to 1.1.1.1 over a maximum of 30 hops",
    "",
    "  1     1 ms    <1 ms    <1 ms  192.168.68.1 ",
    "  2     *        *        *     Request timed out.",
    "  3     9 ms     8 ms     *     203.0.113.9 ",
    "  4  *  <1 ms  2 ms  1.1.1.1 ",
    "",
    "Trace complete.",
  ].join("\r\n");

  it("reads hops, addresses and the first measured probe in any language", () => {
    expect(parseTracert(OUT, "1.1.1.1")).toEqual({
      status: "ok",
      hops: [
        { ttl: 1, address: "192.168.68.1", rttMs: 1 },
        { ttl: 2, address: null, rttMs: null },
        { ttl: 3, address: "203.0.113.9", rttMs: 9 },
        { ttl: 4, address: "1.1.1.1", rttMs: 0.5 },
      ],
      reached: true,
      pmtu: null,
    });
  });

  it("an unreachable report is a hop, but only the target's own address means reached", () => {
    const out = "  1  192.168.1.5  reports: Destination host unreachable.\r\n";
    expect(parseTracert(out, "1.1.1.1")).toMatchObject({
      hops: [{ ttl: 1, address: "192.168.1.5", rttMs: null }],
      reached: false,
    });
  });

  it("reads IPv6 hops", () => {
    const out = "  1    <1 ms    <1 ms    <1 ms  2001:db8::1 \r\n";
    expect(parseTracert(out, "2001:db8::2").hops).toEqual([
      { ttl: 1, address: "2001:db8::1", rttMs: 0.5 },
    ]);
  });
});

describe("windows probe", () => {
  type Call = { file: string; args: string[]; env?: NodeJS.ProcessEnv; hide?: boolean; t: number };
  const make = (out: string, err: (Error & { code?: unknown }) | null = null) => {
    const calls: Call[] = [];
    const probe = createSystemProbe(
      (file, args, o, cb) => {
        calls.push({ file, args, env: o.env, hide: o.windowsHide, t: o.timeout });
        cb(err, out, "");
      },
      undefined,
      "win32",
    );
    return { probe, calls };
  };
  const REPLY = "Reply from 203.0.113.7: bytes=32 time=3ms TTL=57\r\n";

  it("runs the System32 tools hidden with only SystemRoot and PATH", async () => {
    process.env.DECO_PASSWORD = "very-secret";
    try {
      const { probe, calls } = make(REPLY);
      await probe.pingStats("203.0.113.7", {
        count: 1,
        payload: 1452,
        dontFragment: true,
      });
      const c = calls[0]!;
      expect(c.file).toBe(winToolPath("PING.EXE"));
      expect(c.file).toMatch(/System32\\PING\.EXE$/);
      expect(c.args).toEqual([
        "-n",
        "1",
        "-w",
        String(limits.diagPingWaitMs),
        "-4",
        "-l",
        "1452",
        "-f",
        "203.0.113.7",
      ]);
      expect(c.hide).toBe(true);
      expect(Object.keys(c.env!).toSorted()).toEqual(["PATH", "SystemRoot"]);
      expect(JSON.stringify(c.env)).not.toContain("very-secret");
    } finally {
      delete process.env.DECO_PASSWORD;
    }
  });

  it("the kill timeout covers a slow second per echo and a lost echo's whole wait", async () => {
    const { probe, calls } = make(REPLY);
    await probe.pingStats("203.0.113.7");
    expect(calls[0]!.args.slice(0, 2)).toEqual(["-n", String(limits.diagPingCount)]);
    expect(calls[0]!.t).toBe(
      limits.diagPingCount * Math.max(limits.diagWinPingIntervalMs, limits.diagPingWaitMs) +
        limits.diagExecMarginMs,
    );
  });

  it("-f is IPv4 only: IPv6 with don't-fragment is unavailable, not a false pass", async () => {
    const { probe, calls } = make(REPLY);
    expect(await probe.pingStats("2001:db8::1", { dontFragment: true })).toEqual({
      status: "unavailable",
    });
    expect(calls).toHaveLength(0);
    await probe.pingStats("2001:db8::1", { count: 1 });
    expect(calls[0]!.args).toContain("-6");
  });

  it("ping(host) decides from the replies: exit 0 on 'unreachable' is no reply", async () => {
    expect(await make(REPLY).probe.ping("203.0.113.7")).toBe("reply");
    const lie = "Reply from 192.168.68.5: Destination host unreachable.\r\n";
    expect(await make(lie, null).probe.ping("203.0.113.7")).toBe("no_reply");
    const enoent = Object.assign(new Error("x"), { code: "ENOENT" });
    expect(await make("", enoent).probe.ping("203.0.113.7")).toBe("unavailable");
  });

  it("a missing ping.exe is unavailable", async () => {
    const enoent = Object.assign(new Error("x"), { code: "ENOENT" });
    expect(await make("", enoent).probe.pingStats("203.0.113.7")).toEqual({
      status: "unavailable",
    });
  });

  it("tracert fits its timeout and keeps partial output", async () => {
    const { probe, calls } = make("  1    <1 ms    <1 ms    <1 ms  192.168.68.1 \r\n");
    expect(await probe.tracepath("203.0.113.7")).toMatchObject({
      status: "ok",
      hops: [{ ttl: 1 }],
      reached: false,
      pmtu: null,
    });
    expect(calls[0]!.file).toMatch(/System32\\TRACERT\.EXE$/);
    expect(calls[0]!.args).toEqual([
      "-d",
      "-h",
      String(limits.diagTracepathMaxHops),
      "-w",
      String(limits.diagWinTracertWaitMs),
      "-4",
      "203.0.113.7",
    ]);
    expect(calls[0]!.hide).toBe(true);
    expect(
      limits.diagTracepathMaxHops * limits.diagWinTracertProbesPerHop * limits.diagWinTracertWaitMs,
    ).toBeLessThanOrEqual(limits.diagTracepathTimeoutMs);
  });

  it("icmpMode is raw when loopback answers, else unavailable, with no Linux file reads", async () => {
    expect(await make("Reply from 127.0.0.1: bytes=32 time<1ms TTL=128").probe.icmpMode()).toBe(
      "raw",
    );
    expect(await make("Request timed out.").probe.icmpMode()).toBe("unavailable");
  });
});

describe.runIf(process.platform === "win32")("real Windows tools", () => {
  it("pings loopback and traces it", async () => {
    const probe = createSystemProbe();
    expect(await probe.ping("127.0.0.1")).toBe("reply");
    expect(await probe.pingStats("127.0.0.1", { count: 1 })).toMatchObject({ received: 1 });
    expect(await probe.icmpMode()).toBe("raw");
    expect(await probe.tracepath("127.0.0.1")).toMatchObject({ reached: true, pmtu: null });
  }, 30_000);
});
