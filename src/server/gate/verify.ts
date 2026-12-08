// Verify = read-back equality on the changed fields. Paths are dotted
// ("a.b.0"), the same in the write params, the read result and the snapshot.

export function getPath(value: unknown, path: string): unknown {
  let cur = value;
  for (const key of path.split(".")) {
    if (cur === null || typeof cur !== "object") return undefined;
    cur = (cur as Record<string, unknown>)[key];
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

// The paths whose read-back differs from what it should be (empty = verified).
export function mismatches(actual: Record<string, unknown>, expected: Record<string, unknown>) {
  return Object.keys(expected).filter(
    (path) => actual[path] === undefined || !sameValue(actual[path], expected[path]),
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
