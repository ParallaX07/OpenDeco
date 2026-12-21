import { SECRET_KEYS, type Env } from "./env.ts";

// All logging goes through redact(). Secret values are masked wherever they
// appear in a string, an Error (including its cause chain) or a JSON object.

const MASK = "[redacted]";
const secrets = new Set<string>();
// A MAC address (six hex pairs, colons or dashes): client identifiers are not
// logged. Masked after the secrets so a secret that looks like one still counts.
const MAC_LIKE = /\b[0-9a-f]{2}(?:([:-])[0-9a-f]{2}(?:\1[0-9a-f]{2}){4})\b/gi;

export function registerSecrets(env: Partial<Pick<Env, (typeof SECRET_KEYS)[number]>>): void {
  for (const key of SECRET_KEYS) {
    const value = env[key];
    if (!value) continue;
    secrets.add(value);
    // Objects are JSON-stringified before masking, so a secret with `"` or `\`
    // would otherwise survive in its escaped form.
    const escaped = JSON.stringify(value).slice(1, -1);
    if (escaped !== value) secrets.add(escaped);
    // The email is trimmed and lowercased before it is sent to the router.
    if (key === "DECO_EMAIL") secrets.add(value.trim().toLowerCase());
    // The ONU login form carries the password as base64.
    if (key === "ONU_PASSWORD") {
      const b64 = Buffer.from(value, "utf8").toString("base64");
      secrets.add(b64);
      // As the URL-encoded form body carries it ("=" padding, "+" and "/").
      secrets.add(encodeURIComponent(b64));
    }
  }
}

// A secret typed in the panel (the PPPoE IPv6 password): masked from then on, as typed and
// as the base64 the router body carries. Kept for the process's life; a handful at most.
export function registerSecretValue(value: string): void {
  if (!value) return;
  secrets.add(value);
  const escaped = JSON.stringify(value).slice(1, -1);
  if (escaped !== value) secrets.add(escaped);
  secrets.add(Buffer.from(value, "utf8").toString("base64"));
}

// ceiling: five causes deep is more than any error chain here; a longer or
// cyclic chain is cut off instead of looping.
const MAX_CAUSE_DEPTH = 5;

function errorText(err: Error, depth = 0): string {
  const text = err.stack ?? err.message;
  if (err.cause === undefined || depth >= MAX_CAUSE_DEPTH) return text;
  const cause = err.cause instanceof Error ? errorText(err.cause, depth + 1) : stringify(err.cause);
  return `${text}\ncause: ${cause}`;
}

function stringify(input: unknown): string {
  try {
    return JSON.stringify(input) ?? String(input);
  } catch {
    return String(input);
  }
}

export function redact(input: unknown): string {
  let text: string;
  if (typeof input === "string") text = input;
  else if (input instanceof Error) text = errorText(input);
  else text = stringify(input);
  // Longest first, so a secret that contains another is masked whole.
  for (const secret of [...secrets].sort((a, b) => b.length - a.length)) {
    text = text.split(secret).join(MASK);
  }
  // After the secrets, so a secret that contains a MAC-like part is masked whole first.
  return text.replace(MAC_LIKE, "[mac]");
}

type Level = "info" | "warn" | "error";

function write(level: Level, parts: unknown[]): void {
  const line = parts.map(redact).join(" ");
  const out = level === "info" ? console.log : console[level];
  out(`${new Date().toISOString()} ${level} ${line}`);
}

export const log = {
  info: (...parts: unknown[]) => write("info", parts),
  warn: (...parts: unknown[]) => write("warn", parts),
  error: (...parts: unknown[]) => write("error", parts),
};
