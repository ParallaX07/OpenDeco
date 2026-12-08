// Router text fields (names, nicknames) are base64 UTF-8.
export function decodeText(b64: string | undefined): string {
  if (!b64) return "";
  return Buffer.from(b64, "base64").toString("utf8");
}
