// Router text fields. Client names are base64 UTF-8, but node nicknames on our
// M4 (fw 1.8.2) are plain room keys picked in the app ("bedroom",
// "master_bedroom"). So decode only strict base64 that yields clean UTF-8, and
// otherwise keep the text as sent.

const STRICT_B64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;
// Control characters mean the bytes were not text.
// eslint-disable-next-line no-control-regex -- matching them is the point
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;

export function decodeText(value: string | undefined): string {
  if (!value) return "";
  if (!STRICT_B64.test(value)) return value;
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(Buffer.from(value, "base64"));
    return text && !CONTROL.test(text) ? text : value;
  } catch {
    return value;
  }
}

// A node's display name: a custom (base64) name as is, a preset room key as
// words ("master_bedroom" -> "Master Bedroom").
export function nodeName(nickname: string | undefined, custom?: string): string {
  if (nickname === "custom" && custom) return decodeText(custom);
  const text = decodeText(nickname);
  if (!/^[a-z]+(?:_[a-z0-9]+)*$/.test(text)) return text;
  return text
    .split("_")
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(" ");
}
