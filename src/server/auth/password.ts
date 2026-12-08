// The panel's own login password: hashed with Node's scrypt.
//
// Stored (PANEL_PASSWORD_HASH) as
//   scrypt:<N>:<r>:<p>:<salt base64url>:<hash base64url>
// e.g. scrypt:16384:8:1:q1w2...:Zx9... Colons and base64url only, so the value
// survives .env files and Docker Compose interpolation (no `$`). Make one with
// `vp run hash-password`.

import { createHash, randomBytes, scrypt, timingSafeEqual } from "node:crypto";

const KEY_LEN = 64;
const SALT_LEN = 16;
// ceiling: N=16384, r=8, p=1 (about 16 MiB, tens of ms per check), the common
// interactive-login setting. Raise N here; old hashes keep their own params.
const COST = { N: 16384, r: 8, p: 1 };

function derive(password: string, salt: Buffer, N: number, r: number, p: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    // maxmem: scrypt needs 128*N*r bytes; leave headroom so a stored cost works.
    scrypt(password, salt, KEY_LEN, { N, r, p, maxmem: 256 * N * r }, (err, key) =>
      err ? reject(err) : resolve(key),
    );
  });
}

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(SALT_LEN);
  const { N, r, p } = COST;
  const key = await derive(password, salt, N, r, p);
  return `scrypt:${N}:${r}:${p}:${salt.toString("base64url")}:${key.toString("base64url")}`;
}

type Parsed = { N: number; r: number; p: number; salt: Buffer; key: Buffer };

export function parseHash(stored: string): Parsed | undefined {
  const parts = stored.split(":");
  if (parts.length !== 6 || parts[0] !== "scrypt") return undefined;
  const [N, r, p] = parts.slice(1, 4).map(Number) as [number, number, number];
  const salt = Buffer.from(parts[4]!, "base64url");
  const key = Buffer.from(parts[5]!, "base64url");
  // N must be a power of two; cap it so a typo cannot ask for gigabytes.
  const ok =
    [N, r, p].every((n) => Number.isSafeInteger(n) && n > 0) &&
    (N & (N - 1)) === 0 &&
    N <= 1 << 20 &&
    r <= 32 &&
    p <= 16 &&
    salt.length > 0 &&
    key.length > 0;
  return ok ? { N, r, p, salt, key } : undefined;
}

// False for a wrong password and for a malformed hash. The compare is constant
// time.
export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const parsed = parseHash(stored);
  if (!parsed) return false;
  const key = await derive(password, parsed.salt, parsed.N, parsed.r, parsed.p).catch(
    () => undefined,
  );
  return key !== undefined && key.length === parsed.key.length && timingSafeEqual(key, parsed.key);
}

// Constant-time string compare (hashes first, so lengths do not leak).
export function safeEqual(a: string, b: string): boolean {
  const h = (s: string) => createHash("sha256").update(s).digest();
  return timingSafeEqual(h(a), h(b));
}
