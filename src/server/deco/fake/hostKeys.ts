// Host keys for the fake Deco. The M4 offers `ecdsa-sha2-nistp521` and
// `ssh-rsa`; the fake offers both so the client's fixed host-key order is
// exercised. Two sets exist so a test can swap the keys ("firmware update").
// Generated once per process, never written to disk.

import { createHash } from "node:crypto";
import { createRequire } from "node:module";

// ssh2 is CommonJS and Node cannot see `utils` as a named export of it.
const { utils } = createRequire(import.meta.url)("ssh2") as typeof import("ssh2");

export type HostKeySet = { ecdsa: string; rsa: string };

const cache = new Map<"a" | "b", HostKeySet>();

export function hostKeySet(which: "a" | "b"): HostKeySet {
  let set = cache.get(which);
  if (!set) {
    set = {
      ecdsa: utils.generateKeyPairSync("ecdsa", { bits: 521 }).private,
      rsa: utils.generateKeyPairSync("rsa", { bits: 2048 }).private,
    };
    cache.set(which, set);
  }
  return set;
}

// "SHA256:<unpadded base64>" of the public key, as the transport pins it.
export function fingerprintOf(privateKey: string): string {
  const parsed = utils.parseKey(privateKey);
  if (parsed instanceof Error) throw parsed;
  const key = Array.isArray(parsed) ? parsed[0]! : parsed;
  const digest = createHash("sha256").update(key.getPublicSSH()).digest("base64");
  return `SHA256:${digest.replace(/=+$/, "")}`;
}
