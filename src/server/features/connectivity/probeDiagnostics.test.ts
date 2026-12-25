import { describe, expect, it } from "vite-plus/test";
import { isHostname, isIpv6, targetKind } from "../../../shared/probeTarget.ts";
import { limits } from "../../limits.ts";
import { createSystemProbe, parsePing, parseTracepath, type IcmpSys } from "./probe.ts";

const PING_OK = `PING 1.1.1.1 (1.1.1.1) 56(84) bytes of data.
64 bytes from 1.1.1.1: icmp_seq=1 ttl=57 time=10.2 ms
64 bytes from 1.1.1.1: icmp_seq=2 ttl=57 time=11.0 ms

--- 1.1.1.1 ping statistics ---
5 packets transmitted, 4 received, 20% packet loss, time 804ms
rtt min/avg/max/mdev = 9.800/10.600/11.500/0.700 ms
`;
const PING_DEAD = `PING 192.0.2.1 (192.0.2.1) 56(84) bytes of data.

--- 192.0.2.1 ping statistics ---
5 packets transmitted, 0 received, 100% packet loss, time 4090ms
`;
const PING_TOO_BIG = `PING 1.1.1.1 (1.1.1.1) 1452(1480) bytes of data.
ping: local error: message too long, mtu=1400

--- 1.1.1.1 ping statistics ---
1 packets transmitted, 0 received, +1 errors, 100% packet loss, time 0ms
`;
const TRACEPATH = ` 1?: [LOCALHOST]                      pmtu 1500
 1:  192.168.68.1                                          0.512ms
 1:  192.168.68.1                                          0.401ms
 2:  203.0.113.3                                           3.250ms asymm  3
 3:  no reply
 4:  1.1.1.1                                              10.100ms reached
     Resume: pmtu 1480 hops 4 back 4
`;

describe("ping and tracepath parsers", () => {
  it("reads loss and rtt from iputils output", () => {
    expect(parsePing(PING_OK)).toMatchObject({
      sent: 5,
      received: 4,
      lossPct: 20,
      rttMinMs: 9.8,
      rttAvgMs: 10.6,
      rttMaxMs: 11.5,
      tooBig: false,
    });
  });

  it("reads total loss, and a refused big packet with the MTU it names", () => {
    expect(parsePing(PING_DEAD)).toMatchObject({ received: 0, lossPct: 100, rttAvgMs: null });
    expect(parsePing(PING_TOO_BIG)).toMatchObject({ received: 0, tooBig: true, mtu: 1400 });
    expect(
      parsePing("From 10.0.0.1 icmp_seq=1 Frag needed and DF set (mtu = 1492)\n"),
    ).toMatchObject({ tooBig: true, mtu: 1492 });
  });

  it("reads busybox output, and gives up on text with no statistics", () => {
    expect(
      parsePing(
        "2 packets transmitted, 2 packets received, 0% packet loss\nround-trip min/avg/max = 1.0/2.0/3.0 ms",
      ),
    ).toMatchObject({ received: 2, rttAvgMs: 2 });
    expect(parsePing("ping: bad address 'x'")).toBeNull();
    expect(parsePing("connect: Network is unreachable")).toMatchObject({
      noRoute: true,
      received: 0,
    });
  });

  it("parses tracepath hops, silent hops, the local row and the path MTU", () => {
    const t = parseTracepath(TRACEPATH);
    expect(t).toMatchObject({ reached: true, pmtu: 1480 });
    expect(t.hops).toEqual([
      { ttl: 1, address: "192.168.68.1", rttMs: 0.512 },
      { ttl: 2, address: "203.0.113.3", rttMs: 3.25 },
      { ttl: 3, address: null, rttMs: null },
      { ttl: 4, address: "1.1.1.1", rttMs: 10.1 },
    ]);
    expect(parseTracepath("")).toEqual({ status: "ok", hops: [], reached: false, pmtu: null });
  });
});

type Call = { file: string; args: string[]; env?: NodeJS.ProcessEnv };
function probeWith(
  reply: (call: Call) => {
    err?: (Error & { code?: unknown }) | null;
    out?: string;
    errOut?: string;
  },
  sys?: IcmpSys,
) {
  const calls: Call[] = [];
  const probe = createSystemProbe(
    (file, args, opts, cb) => {
      const call = { file, args, env: opts.env };
      calls.push(call);
      const r = reply(call);
      cb(r.err ?? null, r.out ?? "", r.errOut ?? "");
    },
    sys,
    "linux",
  );
  return { probe, calls };
}
const codeErr = (code: unknown) => Object.assign(new Error("x"), { code });

describe("diagnostics probes", () => {
  it("pings an IPv6 literal with -6 and parses the answer", async () => {
    const { probe, calls } = probeWith(() => ({ out: PING_OK }));
    expect(await probe.pingStats("2606:4700:4700::1111")).toMatchObject({
      status: "ok",
      received: 4,
    });
    expect(calls[0]!.file).toBe("ping");
    expect(calls[0]!.args).toContain("-6");
    expect(calls[0]!.args.at(-1)).toBe("2606:4700:4700::1111");
  });

  it("sends a don't-fragment echo of the given size and uses LC_ALL=C with no secrets", async () => {
    process.env.DECO_PASSWORD = "very-secret";
    try {
      const { probe, calls } = probeWith(() => ({ out: PING_TOO_BIG, err: codeErr(1) }));
      const r = await probe.pingStats("1.1.1.1", { count: 1, payload: 1452, dontFragment: true });
      expect(r).toMatchObject({ tooBig: true, mtu: 1400 });
      const args = calls[0]!.args;
      expect(args.join(" ")).toMatch(/-M do/);
      expect(args[args.indexOf("-s") + 1]).toBe("1452");
      expect(calls[0]!.env?.LC_ALL).toBe("C");
      expect(JSON.stringify(calls[0]!.env)).not.toContain("very-secret");
    } finally {
      delete process.env.DECO_PASSWORD;
    }
  });

  it("counts, spacing and waits come from limits.ts", async () => {
    const { probe, calls } = probeWith(() => ({ out: PING_OK }));
    await probe.pingStats("8.8.8.8");
    const a = calls[0]!.args;
    expect(a[a.indexOf("-c") + 1]).toBe(String(limits.diagPingCount));
    expect(a[a.indexOf("-i") + 1]).toBe(String(limits.diagPingIntervalMs / 1000));
  });

  it("never lets an option or a bad name reach a command", async () => {
    const { probe, calls } = probeWith(() => ({ out: PING_OK }));
    for (const bad of ["-f", "-c 1", "1.1.1.1; rm -rf /", "$(id)", "a b", "", "tplinkcloud.com"]) {
      expect(await probe.pingStats(bad)).toEqual({ status: "unavailable" });
      expect(await probe.tracepath(bad)).toEqual({ status: "unavailable" });
    }
    expect(await probe.pingStats("1.1.1.1", { payload: 70_000 })).toEqual({
      status: "unavailable",
    });
    expect(await probe.lookup("example.com", "-x")).toEqual({ status: "unavailable" });
    expect(await probe.lookup("-bad.com")).toEqual({ status: "unavailable" });
    expect(calls).toEqual([]);
  });

  it("a missing binary or a denied ICMP send is unavailable, a silent target is a dead ping", async () => {
    for (const code of ["ENOENT", "EPERM", "EACCES"]) {
      const { probe } = probeWith(() => ({ err: codeErr(code) }));
      expect(await probe.pingStats("1.1.1.1")).toEqual({ status: "unavailable" });
      expect(await probe.tracepath("1.1.1.1")).toEqual({ status: "unavailable" });
    }
    const denied = probeWith(() => ({
      err: codeErr(2),
      errOut: "ping: socket: Operation not permitted",
    }));
    expect(await denied.probe.pingStats("1.1.1.1")).toEqual({ status: "unavailable" });
    const dead = probeWith(() => ({ err: codeErr(1), out: PING_DEAD }));
    expect(await dead.probe.pingStats("192.0.2.1")).toMatchObject({ status: "ok", received: 0 });
    // Ran but printed nothing usable (killed on timeout): no reply, not unavailable.
    const killed = probeWith(() => ({ err: Object.assign(new Error("t"), { killed: true }) }));
    expect(await killed.probe.pingStats("192.0.2.1")).toMatchObject({ status: "ok", received: 0 });
  });

  it("runs tracepath -n with a hop cap and -6 for IPv6", async () => {
    const { probe, calls } = probeWith(() => ({ out: TRACEPATH }));
    expect(await probe.tracepath("1.1.1.1")).toMatchObject({
      status: "ok",
      reached: true,
      pmtu: 1480,
    });
    expect(calls[0]).toMatchObject({ file: "tracepath" });
    expect(calls[0]!.args.slice(0, 3)).toEqual(["-n", "-m", String(limits.diagTracepathMaxHops)]);
    await probe.tracepath("2606:4700:4700::1111");
    expect(calls[1]!.args).toContain("-6");
  });

  it("the ICMP self-test names raw, datagram or unavailable", async () => {
    const sys = (over: Partial<IcmpSys>): IcmpSys => ({
      pingSetuid: () => false,
      uid: () => 1000,
      gid: () => 1000,
      groupRange: () => [0, 2_147_483_647],
      ...over,
    });
    const ok = () => ({ out: "1 packets transmitted, 1 received, 0% packet loss\n" });
    expect(await probeWith(ok, sys({ pingSetuid: () => true })).probe.icmpMode()).toBe("raw");
    expect(await probeWith(ok, sys({})).probe.icmpMode()).toBe("datagram");
    expect(await probeWith(ok, sys({ groupRange: () => [1, 0] })).probe.icmpMode()).toBe("raw");
    expect(await probeWith(() => ({ err: codeErr("ENOENT") }), sys({})).probe.icmpMode()).toBe(
      "unavailable",
    );
    // Checked once, then remembered.
    const once = probeWith(ok, sys({}));
    await once.probe.icmpMode();
    await once.probe.icmpMode();
    expect(once.calls).toHaveLength(1);
  });
});

describe("probe target validation", () => {
  it("accepts IP literals and strict host names only", () => {
    expect(targetKind("1.1.1.1")).toBe("ipv4");
    expect(targetKind("2606:4700:4700::1111")).toBe("ipv6");
    expect(targetKind("example.com")).toBe("hostname");
    for (const bad of [
      "-1.1.1.1",
      "-::1",
      "-example.com",
      "300.1.1.1",
      "a_b.com",
      "foo",
      "1.2.3",
      "a..b.com",
    ]) {
      expect(targetKind(bad), bad).toBeNull();
    }
    expect(isIpv6("-f::1")).toBe(false);
  });

  it("refuses TP-Link hosts", () => {
    for (const h of [
      "tplinkcloud.com",
      "www.tp-link.com",
      "x.tplinkdns.com",
      "tplinkrepeater.net",
    ]) {
      expect(isHostname(h), h).toBe(false);
    }
  });
});
