// What a saved snapshot must never hold. INTERNET_GET returns the stored PPPoE
// password in clear text on the test M4 (docs/protocol/wan.md section 1.3), and
// DDNS_GET returns the provider's username and password (base64) inside
// `ddns_info` (docs/protocol/lan.md section 4). The snapshot table is the gate's
// undo data, kept unredacted, so those are dropped before a read is saved. The
// gate's in-memory copy of the read keeps them (preconditions); no body is ever
// built from them. Pure.

// Wi-Fi passwords, for a WIRELESS_SET job row only (snapshots keep them: they are the undo
// data): a copy of `value` without any `password` key, at any depth.
export function stripPasswords(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stripPasswords);
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([k]) => k !== "password")
      .map(([k, v]) => [k, stripPasswords(v)]),
  );
}

// A copy of `value` without any `password` key inside a `user_info` object, and
// without `username`/`password` inside a `ddns_info` object.
export function stripSnapshotSecrets(value: unknown, parent = ""): unknown {
  if (Array.isArray(value)) return value.map((v) => stripSnapshotSecrets(v, ""));
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(
        ([k]) =>
          !(parent === "user_info" && k === "password") &&
          !(parent === "ddns_info" && (k === "password" || k === "username")),
      )
      .map(([k, v]) => [k, stripSnapshotSecrets(v, k)]),
  );
}
