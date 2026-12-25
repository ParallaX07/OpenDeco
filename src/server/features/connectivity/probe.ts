// The real probes: the system `ping` and `tracepath` (args arrays, no shell, a
// validated target only) and node:dns. Only imported by wiring; tests inject a
// fake Probe or `exec`.
// ceiling: needs a `ping` binary and permission to send ICMP (the Docker image
// installs iputils-ping and iputils-tracepath; under network_mode host the default
// NET_RAW capability suffices, add `cap_add: [NET_RAW]` if a host drops it). Where
// a tool is missing or refused the step is "unavailable" (skipped), never a failed
// link. Output is parsed with LC_ALL=C (docs/protocol/diagnostics.md 2.3).
// On Windows the system PING.EXE and TRACERT.EXE are used instead (winTools.ts).

import { execFile } from "node:child_process";
import { readFileSync, statSync } from "node:fs";
import { Resolver } from "node:dns/promises";
import { isHostname, isIpv4, isIpv6, targetKind } from "../../../shared/probeTarget.ts";
import { limits } from "../../limits.ts";
import {
  parseTracert,
  parseWinPing,
  parseWinReplies,
  winToolEnv,
  winToolPath,
} from "./winTools.ts";
import type {
  DiagnosticsProbe,
  DnsLookup,
  IcmpMode,
  PingOptions,
  PingResult,
  PingStats,
  TracepathHop,
  TracepathResult,
} from "./connectivity.ts";

type ExecError = (Error & { code?: unknown }) | null;
type Exec = (
  file: string,
  args: string[],
  opts: { timeout: number; env?: NodeJS.ProcessEnv; windowsHide?: boolean },
  cb: (err: ExecError, stdout: string, stderr: string) => void,
) => unknown;

const UNAVAILABLE_CODES = ["ENOENT", "EPERM", "EACCES"];
// Only what the tools need: never the panel's own environment (it holds secrets).
const toolEnv = (): NodeJS.ProcessEnv => ({ LC_ALL: "C", PATH: process.env.PATH });

const cannotRun = (err: ExecError, stderr: string): boolean =>
  !!err &&
  (UNAVAILABLE_CODES.includes(String(err.code)) ||
    /operation not permitted|permission denied/i.test(stderr));

// --- Parsers (exported for the tests) ---

const num = (v: string | undefined): number | null => {
  const n = v === undefined ? NaN : Number(v);
  return Number.isFinite(n) ? n : null;
};

// iputils and busybox ping output. `null`: no statistics line (the tool failed
// before sending, e.g. an unreachable network or a bad argument).
export function parsePing(
  stdout: string,
  stderr = "",
): Extract<PingStats, { status: "ok" }> | null {
  const text = `${stdout}\n${stderr}`;
  const tx = /(\d+) packets transmitted, (\d+) (?:packets )?received/.exec(text);
  const tooBig = /message too long|frag(?:mentation)? needed/i.test(text);
  const mtu = num(/\bmtu\s*=\s*(\d+)/i.exec(text)?.[1]);
  const noRoute = /network is unreachable/i.test(text);
  if (!tx) {
    return noRoute || tooBig
      ? {
          status: "ok",
          sent: 0,
          received: 0,
          lossPct: 100,
          rttMinMs: null,
          rttAvgMs: null,
          rttMaxMs: null,
          tooBig,
          mtu,
          noRoute,
        }
      : null;
  }
  const sent = Number(tx[1]);
  const received = Number(tx[2]);
  const loss = num(/(\d+(?:\.\d+)?)% packet loss/.exec(text)?.[1]);
  const rtt = /(?:rtt|round-trip) min\/avg\/max(?:\/mdev)? = ([\d.]+)\/([\d.]+)\/([\d.]+)/.exec(
    text,
  );
  return {
    status: "ok",
    sent,
    received,
    lossPct: loss ?? (sent > 0 ? Math.round(((sent - received) / sent) * 100) : 100),
    rttMinMs: num(rtt?.[1]),
    rttAvgMs: num(rtt?.[2]),
    rttMaxMs: num(rtt?.[3]),
    tooBig,
    mtu,
    noRoute,
  };
}

// `tracepath -n` output: one line per hop ("2:  203.0.113.3  3.2ms asymm 3"),
// "no reply" for a silent hop, a "1?:" local row, and a "Resume: pmtu N" line.
export function parseTracepath(stdout: string): Extract<TracepathResult, { status: "ok" }> {
  const hops = new Map<number, TracepathHop>();
  let reached = false;
  let pmtu: number | null = null;
  for (const line of stdout.split("\n")) {
    const resume = /Resume:\s+pmtu\s+(\d+)/.exec(line);
    if (resume) {
      pmtu = Number(resume[1]);
      continue;
    }
    const m = /^\s*(\d+)(\??):\s+(.*)$/.exec(line);
    if (!m) continue;
    const ttl = Number(m[1]);
    const rest = m[3]!;
    const seenPmtu = num(/\bpmtu\s+(\d+)/.exec(rest)?.[1]);
    if (seenPmtu !== null && pmtu === null) pmtu = seenPmtu;
    // "1?:" is the local row ("[LOCALHOST] pmtu 1500"), not a hop.
    if (m[2] === "?" || rest.startsWith("[LOCALHOST]")) continue;
    if (/\breached\b/.test(rest)) reached = true;
    if (hops.has(ttl) && hops.get(ttl)!.address !== null) continue;
    if (rest.startsWith("no reply")) {
      hops.set(ttl, { ttl, address: null, rttMs: null });
      continue;
    }
    const h = /^(\S+)\s+(?:([\d.]+)ms)?/.exec(rest);
    if (h) hops.set(ttl, { ttl, address: h[1]!, rttMs: num(h[2]) });
  }
  return {
    status: "ok",
    hops: [...hops.values()].toSorted((a, b) => a.ttl - b.ttl),
    reached,
    pmtu,
  };
}

// --- ICMP mode ---

export type IcmpSys = {
  // The ping binary has the setuid bit.
  pingSetuid(): boolean;
  uid(): number;
  gid(): number;
  // net.ipv4.ping_group_range, or null when unreadable.
  groupRange(): [number, number] | null;
};

const PING_PATHS = ["/usr/bin/ping", "/bin/ping"];
export const systemIcmp: IcmpSys = {
  pingSetuid() {
    for (const p of PING_PATHS) {
      try {
        return (statSync(p).mode & 0o4000) !== 0;
      } catch {
        // try the next path
      }
    }
    return false;
  },
  uid: () => process.getuid?.() ?? -1,
  gid: () => process.getgid?.() ?? -1,
  groupRange() {
    try {
      const [lo, hi] = readFileSync("/proc/sys/net/ipv4/ping_group_range", "utf8")
        .trim()
        .split(/\s+/)
        .map(Number);
      return Number.isFinite(lo) && Number.isFinite(hi) ? [lo!, hi!] : null;
    } catch {
      return null;
    }
  },
};

export function createSystemProbe(
  exec: Exec = execFile as Exec,
  sys: IcmpSys = systemIcmp,
  platform: NodeJS.Platform = process.platform,
): DiagnosticsProbe {
  const win = platform === "win32";
  const run = (file: string, args: string[], timeout: number) =>
    new Promise<{ err: ExecError; stdout: string; stderr: string }>((resolve) => {
      const opts = win
        ? { timeout, env: winToolEnv(), windowsHide: true }
        : { timeout, env: toolEnv() };
      exec(file, args, opts, (err, stdout, stderr) =>
        resolve({ err, stdout: String(stdout ?? ""), stderr: String(stderr ?? "") }),
      );
    });

  // PING.EXE: -n count, -w ms, no interval (one echo a second; a lost echo costs the whole
  // wait), -f is IPv4 only.
  async function winPingStats(host: string, opts: PingOptions): Promise<PingStats> {
    const kind = targetKind(host);
    if (!kind || (kind === "ipv6" && opts.dontFragment)) return { status: "unavailable" };
    const count = Math.max(1, opts.count ?? limits.diagPingCount);
    const args = ["-n", String(count), "-w", String(limits.diagPingWaitMs)];
    args.push(kind === "ipv6" ? "-6" : "-4");
    if (opts.payload !== undefined) {
      if (!Number.isInteger(opts.payload) || opts.payload < 0 || opts.payload > 65_507) {
        return { status: "unavailable" };
      }
      args.push("-l", String(opts.payload));
    }
    if (opts.dontFragment) args.push("-f");
    args.push(host);
    const timeout =
      count * Math.max(limits.diagWinPingIntervalMs, limits.diagPingWaitMs) +
      limits.diagExecMarginMs;
    const { err, stdout, stderr } = await run(winToolPath("PING.EXE"), args, timeout);
    const parsed = parseWinPing(stdout, count);
    if (parsed.received === 0 && !stdout.trim() && cannotRun(err, stderr)) {
      return { status: "unavailable" };
    }
    return parsed;
  }

  async function pingStats(host: string, opts: PingOptions = {}): Promise<PingStats> {
    if (win) return winPingStats(host, opts);
    const kind = targetKind(host);
    if (!kind) return { status: "unavailable" };
    const count = Math.max(1, opts.count ?? limits.diagPingCount);
    const args = [
      "-n",
      "-c",
      String(count),
      "-i",
      String(limits.diagPingIntervalMs / 1_000),
      "-W",
      String(Math.max(1, Math.ceil(limits.diagPingWaitMs / 1_000))),
    ];
    if (kind === "ipv6") args.push("-6");
    if (kind === "ipv4") args.push("-4");
    if (opts.dontFragment) args.push("-M", "do");
    if (opts.payload !== undefined) {
      if (!Number.isInteger(opts.payload) || opts.payload < 0 || opts.payload > 65_507) {
        return { status: "unavailable" };
      }
      args.push("-s", String(opts.payload));
    }
    args.push(host);
    const timeout =
      count * limits.diagPingIntervalMs + limits.diagPingWaitMs + limits.diagExecMarginMs;
    const { err, stdout, stderr } = await run("ping", args, timeout);
    const parsed = parsePing(stdout, stderr);
    if (parsed) return parsed;
    if (cannotRun(err, stderr)) return { status: "unavailable" };
    // Ran, but sent nothing usable (name did not resolve, killed on timeout): no reply.
    return {
      status: "ok",
      sent: count,
      received: 0,
      lossPct: 100,
      rttMinMs: null,
      rttAvgMs: null,
      rttMaxMs: null,
      tooBig: false,
      mtu: null,
      noRoute: false,
    };
  }

  let mode: Promise<IcmpMode> | undefined;

  return {
    ping(host) {
      if (!isIpv4(host)) return Promise.resolve<PingResult>("unavailable");
      if (win) {
        return run(
          winToolPath("PING.EXE"),
          ["-n", "1", "-w", String(limits.connectivityPingTimeoutMs), "-4", host],
          limits.connectivityPingTimeoutMs + 1_000,
        ).then<PingResult>(({ err, stdout, stderr }) => {
          // The exit code lies (0 on "Destination host unreachable"): decide from the replies.
          if (parseWinReplies(stdout).length > 0) return "reply";
          return !stdout.trim() && cannotRun(err, stderr) ? "unavailable" : "no_reply";
        });
      }
      const seconds = String(Math.max(1, Math.ceil(limits.connectivityPingTimeoutMs / 1_000)));
      return new Promise((resolve) => {
        exec(
          "ping",
          ["-c", "1", "-W", seconds, host],
          { timeout: limits.connectivityPingTimeoutMs + 1_000, env: toolEnv() },
          (err, _out, stderr) => {
            if (!err) return resolve("reply");
            resolve(cannotRun(err, stderr ?? "") ? "unavailable" : "no_reply");
          },
        );
      });
    },
    async resolve(name) {
      // A fresh resolver per lookup: the system's servers, our own timeout.
      const resolver = new Resolver({ timeout: limits.connectivityDnsTimeoutMs, tries: 1 });
      try {
        return (await resolver.resolve4(name)).length > 0;
      } catch {
        return false;
      }
    },
    pingStats,
    async tracepath(host): Promise<TracepathResult> {
      const kind = targetKind(host);
      if (!kind) return { status: "unavailable" };
      if (win) {
        // 3 probes a hop, one after another: hops * 3 * wait fits diagTracepathTimeoutMs.
        const winArgs = [
          "-d",
          "-h",
          String(limits.diagTracepathMaxHops),
          "-w",
          String(limits.diagWinTracertWaitMs),
          kind === "ipv6" ? "-6" : "-4",
          host,
        ];
        const r = await run(winToolPath("TRACERT.EXE"), winArgs, limits.diagTracepathTimeoutMs);
        if (!r.stdout.trim() && cannotRun(r.err, r.stderr)) return { status: "unavailable" };
        // Measured on Windows 11: a kill on timeout keeps the hops printed so far.
        return parseTracert(r.stdout, host);
      }
      const args = ["-n", "-m", String(limits.diagTracepathMaxHops)];
      if (kind === "ipv6") args.push("-6");
      args.push(host);
      const { err, stdout, stderr } = await run("tracepath", args, limits.diagTracepathTimeoutMs);
      if (cannotRun(err, stderr)) return { status: "unavailable" };
      // A timeout kills the trace but leaves the hops printed so far.
      return parseTracepath(stdout);
    },
    async lookup(name, server): Promise<DnsLookup> {
      if (!isHostname(name) || (server !== undefined && !isIpv4(server) && !isIpv6(server))) {
        return { status: "unavailable" };
      }
      const resolver = new Resolver({ timeout: limits.diagDnsTimeoutMs, tries: 1 });
      if (server !== undefined) resolver.setServers([server]);
      const started = Date.now();
      try {
        const answers = await resolver.resolve4(name);
        return {
          status: answers.length > 0 ? "ok" : "fail",
          ms: Date.now() - started,
          addresses: answers.length,
          code: null,
        };
      } catch (err) {
        const code = (err as { code?: unknown }).code;
        return {
          status: "fail",
          ms: null,
          addresses: 0,
          code: typeof code === "string" ? code : null,
        };
      }
    },
    icmpMode() {
      mode ??= (async (): Promise<IcmpMode> => {
        const lo = await pingStats("127.0.0.1", { count: 1 });
        if (lo.status !== "ok" || lo.received === 0) return "unavailable";
        // Windows has no setuid or ping_group_range: ping.exe answered, so ICMP works.
        if (win) return "raw";
        if (sys.uid() === 0 || sys.pingSetuid()) return "raw";
        const range = sys.groupRange();
        const gid = sys.gid();
        // ceiling: a file capability on ping also reads as "datagram" when the group is
        // inside the range; both work, and only a total failure changes what a run can say.
        return range && gid >= range[0] && gid <= range[1] ? "datagram" : "raw";
      })();
      return mode;
    },
  };
}
