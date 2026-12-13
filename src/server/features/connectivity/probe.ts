// The real probes: the system `ping` (args array, no shell, IPv4 literal only)
// and node:dns. Only imported by wiring; tests inject a fake Probe or `exec`.
// ceiling: needs a `ping` binary and permission to send ICMP (the Docker image
// installs iputils-ping; under network_mode host the default NET_RAW capability
// suffices, add `cap_add: [NET_RAW]` if a host drops it). Where ping is missing
// or refused the step is "unavailable" (skipped), never a failed link.

import { execFile } from "node:child_process";
import { Resolver } from "node:dns/promises";
import { limits } from "../../limits.ts";
import { isIpv4, type PingResult, type Probe } from "./connectivity.ts";

type Exec = (
  file: string,
  args: string[],
  opts: { timeout: number },
  cb: (err: (Error & { code?: unknown }) | null, stdout: string, stderr: string) => void,
) => unknown;

const UNAVAILABLE_CODES = ["ENOENT", "EPERM", "EACCES"];

export function createSystemProbe(exec: Exec = execFile as Exec): Probe {
  return {
    ping(host) {
      if (!isIpv4(host)) return Promise.resolve<PingResult>("unavailable");
      const seconds = String(Math.max(1, Math.ceil(limits.connectivityPingTimeoutMs / 1_000)));
      return new Promise((resolve) => {
        exec(
          "ping",
          ["-c", "1", "-W", seconds, host],
          { timeout: limits.connectivityPingTimeoutMs + 1_000 },
          (err, _out, stderr) => {
            if (!err) return resolve("reply");
            const cannot =
              UNAVAILABLE_CODES.includes(String(err.code)) ||
              /operation not permitted|permission denied/i.test(stderr ?? "");
            resolve(cannot ? "unavailable" : "no_reply");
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
  };
}
