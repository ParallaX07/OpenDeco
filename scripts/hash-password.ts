// hash-password -- prints a PANEL_PASSWORD_HASH for .env.
//
//   vp run hash-password          (prompts, input hidden)
//   echo -n 'pw' | vp run hash-password
//
// Format: scrypt:<N>:<r>:<p>:<salt>:<hash>, see src/server/auth/password.ts.

import { hashPassword } from "../src/server/auth/password.ts";
import { Cancelled, readHidden } from "../src/server/setup/prompt.ts";

async function readPassword(): Promise<string> {
  if (!process.stdin.isTTY) {
    const chunks: Buffer[] = [];
    for await (const c of process.stdin) chunks.push(c as Buffer);
    // Windows PowerShell puts a byte order mark before piped text; TextDecoder drops it.
    return new TextDecoder().decode(Buffer.concat(chunks)).replace(/\r?\n$/, "");
  }
  return readHidden("Panel password (hidden): ").catch((err: unknown) => {
    if (err instanceof Cancelled) process.exit(130);
    throw err;
  });
}

const password = await readPassword();
if (password === "") {
  console.error("empty password");
  process.exit(1);
}
console.log(await hashPassword(password));
