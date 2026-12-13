// What a saved snapshot must never hold. INTERNET_GET returns the stored PPPoE
// password in clear text on our M4 (docs/protocol/wan.md section 1.3), and the
// snapshot table is the gate's undo data, kept unredacted. So the password is
// dropped before a read is saved. The gate's in-memory copy of the read keeps it
// (preconditions); no body is ever built from it. Pure.

// A copy of `value` without any `password` key inside a `user_info` object.
export function stripSnapshotSecrets(value: unknown, inUserInfo = false): unknown {
  if (Array.isArray(value)) return value.map((v) => stripSnapshotSecrets(v, false));
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([k]) => !(inUserInfo && k === "password"))
      .map(([k, v]) => [k, stripSnapshotSecrets(v, k === "user_info")]),
  );
}
