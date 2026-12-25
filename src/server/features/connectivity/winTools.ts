// Windows host tools: PING.EXE, TRACERT.EXE and ARP.EXE (full System32 paths, a minimal
// environment) and parsers for their output. Pure apart from reading process.env.
// Windows prints these tools in the display language and the OEM code page, so replies
// are recognised by their shape (a number after `=` or `<` and a unit), never by words.

import { win32 } from "node:path";
import { isIpv4, isIpv6 } from "../../../shared/probeTarget.ts";
import type { PingStats, TracepathHop, TracepathResult } from "./connectivity.ts";

const WIN_ROOT = String.raw`C:\Windows`;

// The tool by full path, so nothing in the working directory or on PATH is picked up.
export const winToolPath = (
  name: "PING.EXE" | "TRACERT.EXE" | "ARP.EXE",
  systemRoot = process.env.SystemRoot || WIN_ROOT,
): string => win32.join(systemRoot, "System32", name);

// Only what the tools need: never the panel's own environment (it holds secrets).
export const winToolEnv = (): NodeJS.ProcessEnv => ({
  SystemRoot: process.env.SystemRoot || WIN_ROOT,
  PATH: process.env.PATH,
});

// "time<1ms" means under a millisecond. rtt is only ever compared against loss and
// latency thresholds in whole ms, so half a millisecond is a sane stand-in.
const SUB_MS = 0.5;

// A reply line starts at column 0 (statistics lines are indented), has `[=<]number`
// then a unit that is not a digit, and an optional `TTL=n`. Unreachable, TTL-expired
// and timed-out lines carry no such number, so they are not replies.
const REPLY = /^\S.*?([=<])\s?(\d+)\s*[^\d\s=<]+(?:\s+\S+=\d+)?\s*$/;

export function parseWinReplies(stdout: string): number[] {
  const rtts: number[] = [];
  for (const line of stdout.split(/\r?\n/)) {
    const m = REPLY.exec(line);
    if (!m) continue;
    rtts.push(m[1] === "<" ? SUB_MS : Number(m[2]));
  }
  return rtts;
}

// ceiling: these two are matched on English text only. In another display language
// they read as plain loss (the verdict still fails the target; only the "too big" and
// "no route" detail is lost). Replies themselves are language neutral.
const TOO_BIG = /needs to be fragmented/i;
const NO_ROUTE = /transmit failed|General failure|Destination net unreachable/i;

// `sent` is the count asked for. The exit code and the "Lost" statistics are ignored:
// ping.exe exits 0 on "Reply from <own ip>: Destination host unreachable.".
export function parseWinPing(stdout: string, sent: number): Extract<PingStats, { status: "ok" }> {
  const rtts = parseWinReplies(stdout).slice(0, sent);
  const received = rtts.length;
  return {
    status: "ok",
    sent,
    received,
    lossPct: Math.round(((sent - received) / sent) * 100),
    rttMinMs: received ? Math.min(...rtts) : null,
    rttAvgMs: received ? rtts.reduce((a, b) => a + b, 0) / received : null,
    rttMaxMs: received ? Math.max(...rtts) : null,
    tooBig: TOO_BIG.test(stdout),
    mtu: null,
    noRoute: NO_ROUTE.test(stdout),
  };
}

// tracert -d output: "  1     1 ms    <1 ms    <1 ms  192.168.68.1 ", "  2  *  *  *  Request
// timed out.", "  1  192.168.1.5  reports: Destination host unreachable.". The hop is the
// leading number, the address the token that is an IP literal, the rtt the first
// measured probe before it. tracert does not report a path MTU, so pmtu is null.
export function parseTracert(
  stdout: string,
  target: string,
): Extract<TracepathResult, { status: "ok" }> {
  const hops: TracepathHop[] = [];
  let reached = false;
  for (const line of stdout.split(/\r?\n/)) {
    const m = /^\s*(\d+)\s+(.*)$/.exec(line);
    if (!m) continue;
    const tokens = m[2]!.split(/\s+/);
    const at = tokens.findIndex((t) => isIpv4(t) || isIpv6(t));
    const address = at >= 0 ? tokens[at]! : null;
    let rttMs: number | null = null;
    if (address !== null) {
      const probe = /(<?)(\d+)(?=\s|$)/.exec(tokens.slice(0, at).join(" "));
      if (probe) rttMs = probe[1] ? SUB_MS : Number(probe[2]);
      if (address.toLowerCase() === target.toLowerCase()) reached = true;
    }
    hops.push({ ttl: Number(m[1]), address, rttMs });
  }
  return { status: "ok", hops, reached, pmtu: null };
}
