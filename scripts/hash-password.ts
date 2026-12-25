// hash-password -- prints a PANEL_PASSWORD_HASH for .env.
//
//   vp run hash-password          (prompts, input hidden)
//   echo -n 'pw' | vp run hash-password
//
// Format: scrypt:<N>:<r>:<p>:<salt>:<hash>, see src/server/auth/password.ts.

import { hashPassword } from "../src/server/auth/password.ts";

async function readPassword(): Promise<string> {
  if (!process.stdin.isTTY) {
    const chunks: Buffer[] = [];
    for await (const c of process.stdin) chunks.push(c as Buffer);
    // Windows PowerShell puts a byte order mark before piped text; TextDecoder drops it.
    return new TextDecoder().decode(Buffer.concat(chunks)).replace(/\r?\n$/, "");
  }
  process.stderr.write("Panel password (hidden): ");
  process.stdin.setRawMode(true);
  process.stdin.resume();
  return new Promise((resolve) => {
    let pw = "";
    process.stdin.on("data", (d: Buffer) => {
      for (const ch of d.toString("utf8")) {
        if (ch === "\r" || ch === "\n" || ch === "\u0004") {
          process.stdin.setRawMode(false);
          process.stdin.pause();
          process.stderr.write("\n");
          return resolve(pw);
        }
        if (ch === "\u0003") process.exit(130);
        // Backspace is DEL on Linux and macOS, BS on Windows.
        if (ch === "\u007f" || ch === "\b") pw = pw.slice(0, -1);
        else pw += ch;
      }
    });
  });
}

const password = await readPassword();
if (password === "") {
  console.error("empty password");
  process.exit(1);
}
console.log(await hashPassword(password));
