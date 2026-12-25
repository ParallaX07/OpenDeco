// The question shapes of the setup: a number, a text, yes or no. Each asks again until it fits.

import type { Io } from "./prompt.ts";

export async function choose(
  io: Io,
  question: string,
  count: number,
  def: number,
): Promise<number> {
  for (;;) {
    const answer = (await io.ask(`${question} [${def}]: `)).trim();
    const n = answer === "" ? def : Number(answer);
    if (Number.isInteger(n) && n >= 1 && n <= count) return n;
    io.say(`Please type a number from 1 to ${count}.`);
  }
}

export async function askText(
  io: Io,
  question: string,
  def: string | undefined,
  problem: (v: string) => string | undefined,
): Promise<string> {
  for (;;) {
    const answer = (await io.ask(`${question}${def ? ` [${def}]` : ""}: `)).trim() || (def ?? "");
    const wrong = problem(answer);
    if (wrong === undefined) return answer;
    io.say(wrong);
  }
}

export async function askYes(io: Io, question: string, def: boolean): Promise<boolean> {
  const answer = await askText(io, `${question} y or n`, def ? "y" : "n", (v) =>
    /^(y|yes|n|no)$/i.test(v) ? undefined : "Please type y or n.",
  );
  return /^y/i.test(answer);
}
