// The terminal prompts of the setup wizard and of hash-password.

import { createInterface } from "node:readline";

// Ctrl+C, or the input ended, before an answer was given.
export class Cancelled extends Error {
  override name = "Cancelled";
}

export type Io = {
  say(text: string): void;
  ask(question: string): Promise<string>;
  // The answer is not shown.
  askHidden(question: string): Promise<string>;
};

type TtyInput = NodeJS.ReadableStream & { setRawMode(raw: boolean): unknown };

export function readHidden(
  question: string,
  input: TtyInput = process.stdin,
  output: { write(text: string): unknown } = process.stderr,
): Promise<string> {
  output.write(question);
  input.setRawMode(true);
  return new Promise((resolve, reject) => {
    let typed: string[] = [];
    const done = () => {
      input.removeListener("data", onData);
      input.setRawMode(false);
      input.pause();
      output.write("\n");
    };
    const onData = (chunk: Buffer | string) => {
      for (const ch of chunk.toString()) {
        if (ch === "\r" || ch === "\n" || ch === "\u0004") {
          done();
          return resolve(typed.join(""));
        }
        if (ch === "\u0003") {
          done();
          return reject(new Cancelled());
        }
        // An arrow or function key: the rest of this chunk is its escape sequence.
        if (ch === "\u001b") return;
        // Backspace is DEL on Linux and macOS, BS on Windows.
        if (ch === "\u007f" || ch === "\b") typed = typed.slice(0, -1);
        else typed.push(ch);
      }
    };
    input.on("data", onData);
    input.resume();
  });
}

function readLine(question: string): Promise<string> {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  return new Promise((resolve, reject) => {
    let answered = false;
    rl.on("SIGINT", () => rl.close());
    rl.on("close", () => {
      if (answered) return;
      process.stdout.write("\n");
      reject(new Cancelled());
    });
    rl.question(question, (answer) => {
      answered = true;
      rl.close();
      resolve(answer);
    });
  });
}

// In a terminal, or fed by a pipe (one answer per line).
export function terminalIo(): Io {
  const say = (text: string) => void process.stdout.write(`${text}\n`);
  if (process.stdin.isTTY) {
    return { say, ask: readLine, askHidden: (q) => readHidden(q, process.stdin, process.stdout) };
  }
  let lines: AsyncIterator<string> | undefined;
  const next = async (question: string) => {
    // Windows PowerShell puts a byte order mark before piped text.
    lines ??= createInterface({ input: process.stdin })[Symbol.asyncIterator]();
    process.stdout.write(question);
    const line = await lines.next();
    process.stdout.write("\n");
    if (line.done) throw new Cancelled();
    return line.value.replace(/^\uFEFF/, "");
  };
  return { say, ask: next, askHidden: next };
}
