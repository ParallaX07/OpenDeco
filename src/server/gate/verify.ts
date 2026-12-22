import { normalizeMac } from "../../shared/schemas/macClone.ts";
// Verify = read-back equality on the changed fields. Paths are dotted
// ("a.b.0"), the same in the write params, the read result and the snapshot.
// A segment "[key=value]" picks the first array element whose `key` is the
// string `value` ("client_list.[mac=AA-BB].name"), for lists the router does
// not keep in a fixed order. The value cannot contain "." or "]".

const SELECTOR = /^\[([^=\]]+)=([^\]]*)\]$/;

// A trailing "#" counts a list ("client_list.#"): its length, or 0 when the
// key is missing, because some firmwares answer {} for an empty list. The
// read itself must be an object. Anything else under the key is undefined.
export function getPath(value: unknown, path: string): unknown {
  if (path.endsWith(".#")) {
    if (value === null || typeof value !== "object") return undefined;
    const list = getPath(value, path.slice(0, -2));
    return Array.isArray(list) ? list.length : list === undefined ? 0 : undefined;
  }
  let cur = value;
  for (const key of path.split(".")) {
    if (cur === null || typeof cur !== "object") return undefined;
    const sel = SELECTOR.exec(key);
    cur = sel
      ? Array.isArray(cur)
        ? cur.find((e) => (e as Record<string, unknown> | null)?.[sel[1]!] === sel[2])
        : undefined
      : (cur as Record<string, unknown>)[key];
  }
  return cur;
}

// The values at `paths`, keyed by path. A missing path is `undefined`.
export function pickPaths(value: unknown, paths: readonly string[]): Record<string, unknown> {
  return Object.fromEntries(paths.map((p) => [p, getPath(value, p)]));
}

// Deep equality, object key order ignored. No coercion: "420" is not 420.
export function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const ka = Object.keys(a);
  const kb = Object.keys(b);
  if (ka.length !== kb.length) return false;
  return ka.every(
    (k) =>
      Object.hasOwn(b, k) &&
      sameValue((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]),
  );
}

// The Deco reads a guest duration back as a string ("-1") although the app
// sends an int, and an M5 did the same to the guest bandwidth limit
// (docs/protocol/wifi.md): the paths compared as numbers.
const NUMERIC_TEXT = /(^|\.)(access_duration|guest\.bandwidth_limit\.(down|up)stream_bandwidth)$/;
// A MAC the Deco reads back as aa:bb.. or lower case is the same MAC.
const MAC_PATH = /(^|\.)mac$/;
export const sameAt = (path: string, a: unknown, b: unknown) =>
  sameValue(a, b) ||
  (MAC_PATH.test(path) &&
    typeof a === "string" &&
    typeof b === "string" &&
    normalizeMac(a) === normalizeMac(b)) ||
  (NUMERIC_TEXT.test(path) &&
    (typeof a === "string" || typeof a === "number") &&
    (typeof b === "string" || typeof b === "number") &&
    a !== "" &&
    b !== "" &&
    Number(a) === Number(b));

// The paths whose read-back differs from what it should be (empty = verified).
export function mismatches(actual: Record<string, unknown>, expected: Record<string, unknown>) {
  return Object.keys(expected).filter(
    (path) => actual[path] === undefined || !sameAt(path, actual[path], expected[path]),
  );
}

// Dotted paths of every scalar (or array) leaf of `params`: "verify only the
// keys sent". The read-back may carry extra read-only keys (ip, prefix, ...),
// which are never compared because they are not in the list.
export function leafPaths(params: unknown, prefix = ""): string[] {
  if (params === null || typeof params !== "object" || Array.isArray(params)) {
    return prefix ? [prefix] : [];
  }
  return Object.entries(params).flatMap(([k, v]) => leafPaths(v, prefix ? `${prefix}.${k}` : k));
}

// The radio, host, guest and IoT fields that differ between two WIRELESS_GET reads, for a write
// that should leave them alone (Optimize). Names only, never values (passwords are among them).
// `guest.remain_time` counts by itself, so it says nothing.
export function otherWifiChanges(before: unknown, after: unknown): string[] {
  const paths = new Set([...leafPaths(before), ...leafPaths(after)]);
  return [...paths].filter(
    (p) =>
      /^[^.]+\.(radio|host|guest|iot)\./.test(p) &&
      !p.endsWith(".guest.remain_time") &&
      !sameAt(p, getPath(before, p), getPath(after, p)),
  );
}
