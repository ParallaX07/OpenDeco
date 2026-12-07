import { SECRET_KEYS, type Env } from "./env.ts";

// All logging goes through redact() (the project rules -> Rules). Secret values are
// masked wherever they appear in a string, an Error message or a JSON object.

const MASK = "[redacted]";
const secrets = new Set<string>();

export function registerSecrets(env: Partial<Pick<Env, (typeof SECRET_KEYS)[number]>>): void {
  for (const key of SECRET_KEYS) {
    const value = env[key];
    if (value) secrets.add(value);
  }
}

export function redact(input: unknown): string {
  let text: string;
  if (typeof input === "string") text = input;
  else if (input instanceof Error) text = input.stack ?? input.message;
  else {
    try {
      text = JSON.stringify(input) ?? String(input);
    } catch {
      text = String(input);
    }
  }
  // Longest first, so a secret that contains another is masked whole.
  for (const secret of [...secrets].sort((a, b) => b.length - a.length)) {
    text = text.split(secret).join(MASK);
  }
  return text;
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
