// After a PPPoE write the stored account must be as it was and the line must
// have come back (docs/protocol/wan.md section 1.5 "Plan rule"). INTERNET_GET
// returns the stored PPPoE password in clear text on the test M4, so the check
// compares a hash of `ipv4.user_info` held in memory only: never stored,
// logged, returned or put in a body. Pure.

import { createHash } from "node:crypto";

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => v !== null && typeof v === "object" && !Array.isArray(v);

export type PppoeBefore = {
  digest: string;
  username: string | undefined;
  // IPV4_GET before, minus what the body named and the ISP-assigned wan.ip_info.
  kept: Obj;
  body: unknown;
};

// Every setting the body did not name, without wan.ip_info (ISP-assigned while
// auto DNS is on). A write may only change what it names.
export function unnamedSettings(ipv4Read: unknown, body: unknown): Obj {
  const read = isObj(ipv4Read) ? ipv4Read : {};
  const named = isObj(body) && isObj(body.wan) ? Object.keys(body.wan) : [];
  const wan = isObj(read.wan) ? read.wan : {};
  return {
    ...read,
    wan: Object.fromEntries(
      Object.entries(wan).filter(([k]) => k !== "ip_info" && !named.includes(k)),
    ),
  };
}

// Dotted paths (to the first differing value) between two such objects.
export function changedKeys(a: Obj, b: Obj, prefix = ""): string[] {
  return [...new Set([...Object.keys(a), ...Object.keys(b)])].flatMap((k) => {
    const [x, y] = [a[k], b[k]];
    if (isObj(x) && isObj(y)) return changedKeys(x, y, `${prefix}${k}.`);
    return JSON.stringify(x) === JSON.stringify(y) ? [] : [`${prefix}${k}`];
  });
}

const userInfo = (internet: unknown) =>
  isObj(internet) && isObj(internet.ipv4) ? internet.ipv4.user_info : undefined;
const usernameOf = (ipv4Read: unknown) => {
  const u = isObj(ipv4Read) && isObj(ipv4Read.wan) ? ipv4Read.wan.user_info : undefined;
  return isObj(u) && typeof u.username === "string" ? u.username : undefined;
};

export const pppoeDigest = (internet: unknown): string =>
  createHash("sha256")
    .update(JSON.stringify(userInfo(internet) ?? null))
    .digest("hex");

export const pppoeBefore = (ipv4Read: unknown, internet: unknown, body: unknown): PppoeBefore => ({
  digest: pppoeDigest(internet),
  username: usernameOf(ipv4Read),
  kept: unnamedSettings(ipv4Read, body),
  body,
});

export const RE_ENTER_PASSWORD =
  "Writes are stopped. Re-enter the PPPoE username and password in the Deco app to restore the account.";

// null = fine; "lost" = the account changed (no retry helps); "down" = the
// account is intact but the line is not connected yet (worth another look).
export function pppoeProblem(
  before: PppoeBefore,
  ipv4Read: unknown,
  internet: unknown,
): { kind: "lost" | "down"; why: string } | null {
  if (usernameOf(ipv4Read) !== before.username) {
    return { kind: "lost", why: "the PPPoE username no longer reads back as it was" };
  }
  if (pppoeDigest(internet) !== before.digest) {
    return { kind: "lost", why: "the stored PPPoE account changed" };
  }
  const changed = changedKeys(before.kept, unnamedSettings(ipv4Read, before.body));
  if (changed.length > 0) {
    return { kind: "lost", why: `settings the body did not name changed: ${changed.join(", ")}` };
  }
  const status = isObj(internet) && isObj(internet.ipv4) ? internet.ipv4.dial_status : undefined;
  if (status !== "connected") {
    return { kind: "down", why: `the PPPoE line is not connected (${String(status)})` };
  }
  return null;
}
