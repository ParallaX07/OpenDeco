// Edits a .env file that both Node (util.parseEnv, process.loadEnvFile) and Docker
// Compose (env_file) read.

import { parseEnv } from "node:util";

// The value as written after `KEY=`, or undefined when no spelling reads back the
// same in both. Single quotes are literal in both (but Compose reads \' as a quote).
// Double quotes: Node expands \n, Compose also expands $ and other escapes.
// Unquoted: # starts a comment, Compose expands $, the ends are trimmed.
export function quoteValue(value: string): string | undefined {
  if (/[\0\r\n]/.test(value)) return undefined;
  if (/^[\w.,:@/+-]*$/.test(value)) return value;
  const oddBackslashAtEnd = /\\*$/.exec(value)![0].length % 2 === 1;
  if (!value.includes("'") && !oddBackslashAtEnd) return `'${value}'`;
  if (!/["$\\]/.test(value)) return `"${value}"`;
  if (!/[#$]/.test(value) && !/^["'`]|^\s|\s$/.test(value)) return value;
  return undefined;
}

export class EnvWriteError extends Error {
  override name = "EnvWriteError";
}

// Sets the given keys and keeps every other line. Throws rather than return a file
// that does not read back as intended. The error never holds a value.
export function updateEnv(text: string, updates: Record<string, string>): string {
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const lines = text.split(/\r?\n/);
  if (lines.at(-1) === "") lines.pop();
  for (const [key, value] of Object.entries(updates)) {
    const quoted = quoteValue(value);
    if (quoted === undefined) throw new EnvWriteError(`${key} cannot be written to the .env file`);
    const assigns = new RegExp(`^\\s*(?:export\\s+)?${key}\\s*=`);
    const first = lines.findIndex((l) => assigns.test(l));
    const line = `${key}=${quoted}`;
    if (first === -1) lines.push(line);
    else {
      lines[first] = line;
      for (let i = lines.length - 1; i > first; i--) {
        if (assigns.test(lines[i]!)) lines.splice(i, 1);
      }
    }
  }
  const out = `${lines.join(eol)}${eol}`;

  const before: Record<string, string | undefined> = parseEnv(text);
  const after: Record<string, string | undefined> = parseEnv(out);
  const wanted = { ...before, ...updates };
  const wrong = Object.keys(wanted).filter((k) => after[k] !== wanted[k]);
  if (wrong.length > 0) {
    throw new EnvWriteError(`the .env file would not read back correctly (${wrong.join(", ")})`);
  }
  return out;
}
