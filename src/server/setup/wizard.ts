// The setup wizard: asks a few questions and writes .env and start-mode. All
// questions come first and the files last, so cancelling writes nothing.
// It only ever sends the Deco a discovery datagram: it never connects or logs in.

import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseEnv } from "node:util";
import { isIpv4 } from "../../shared/probeTarget.ts";
import { hashPassword } from "../auth/password.ts";
import type { TdpInfo } from "../deco/tdp.ts";
import type { HostNet } from "../gate/lanBody.ts";
import { decoCandidates, hostChoices, isLoopback, modeFromStartMode } from "./choices.ts";
import { quoteValue, updateEnv } from "./envFile.ts";
import type { Io } from "./prompt.ts";

export const START_MODE_FILE = "start-mode";
const MIN_PANEL_PASSWORD = 8;
const EXAMPLE_EMAIL = "you@example.com";

export type SetupDeps = {
  folder: string;
  // .env.example, next to the installed panel.
  templatePath: string;
  docker: boolean;
  platform: NodeJS.Platform;
  io: Io;
  discover: (host: string) => Promise<TdpInfo | null>;
  nets: () => HostNet[];
  timeZone: string | undefined;
  // What "what next" should say: absent means the caller starts the panel itself.
  startHint?: string;
};

const read = (path: string): string | undefined =>
  existsSync(path) ? readFileSync(path, "utf8").replace(/^\uFEFF/, "") : undefined;

function writeAtomic(path: string, text: string): void {
  const temp = `${path}.tmp-${process.pid}`;
  try {
    writeFileSync(temp, text, { mode: 0o600 });
    renameSync(temp, path);
  } finally {
    rmSync(temp, { force: true });
  }
}

async function choose(io: Io, question: string, count: number, def: number): Promise<number> {
  for (;;) {
    const answer = (await io.ask(`${question} [${def}]: `)).trim();
    const n = answer === "" ? def : Number(answer);
    if (Number.isInteger(n) && n >= 1 && n <= count) return n;
    io.say(`Please type a number from 1 to ${count}.`);
  }
}

async function askText(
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

async function askYes(io: Io, question: string, def: boolean): Promise<boolean> {
  const answer = await askText(io, `${question} y or n`, def ? "y" : "n", (v) =>
    /^(y|yes|n|no)$/i.test(v) ? undefined : "Please type y or n.",
  );
  return /^y/i.test(answer);
}

async function askLive({ io, platform }: SetupDeps, def: boolean): Promise<boolean> {
  // The panel's checks against cutting itself off cannot see the network on macOS.
  if (platform === "darwin") {
    io.say("\nOn a Mac the panel runs the demo only (a pretend Deco, nothing real is touched).");
    return false;
  }
  io.say(
    "\nWhat do you want to do?\n" +
      "  1) Try the demo (a pretend Deco, nothing real is touched)\n" +
      "  2) Use my real Deco",
  );
  return (await choose(io, "Choose 1 or 2", 2, def ? 2 : 1)) === 2;
}

// The IANA name as Intl spells it (TZ is case-sensitive on Linux).
function timeZoneName(name: string): string | undefined {
  if (!/^[A-Za-z]/.test(name)) return undefined;
  try {
    return new Intl.DateTimeFormat("en-GB", { timeZone: name }).resolvedOptions().timeZone;
  } catch {
    return undefined;
  }
}

async function askTimeZone(io: Io): Promise<string> {
  io.say("\nYour time zone, so schedules run at your clock time. For example: Europe/London.");
  const name = await askText(io, "Time zone", "UTC", (v) =>
    timeZoneName(v) ? undefined : "That is not a time zone name. Try the form Europe/London.",
  );
  return timeZoneName(name)!;
}

// Typed twice. With `keep`, Enter on the first prompt keeps the saved one (undefined).
async function askSecret(
  io: Io,
  question: string,
  keep: boolean,
  problem: (v: string) => string | undefined,
): Promise<string | undefined> {
  for (;;) {
    const first = await io.askHidden(`${question}${keep ? " [Enter keeps the saved one]" : ""}: `);
    if (first === "" && keep) return undefined;
    const wrong = problem(first);
    if (wrong !== undefined) {
      io.say(wrong);
      continue;
    }
    if ((await io.askHidden("Type it again: ")) === first) return first;
    io.say("The two did not match. Please try again.");
  }
}

async function askDecoAddress(deps: SetupDeps, saved: string | undefined): Promise<string> {
  const { io } = deps;
  io.say("\nLooking for your Deco...");
  const candidates = decoCandidates(deps.nets());
  const replies = await Promise.all(
    candidates.map(async (ip) => ({ ip, info: await deps.discover(ip).catch(() => null) })),
  );
  const found = replies.filter((r) => r.info !== null);
  for (const { ip, info } of found) io.say(`Found ${info!.model ?? "a Deco"} at ${ip}.`);
  if (found.length === 0) {
    io.say(
      "No Deco answered. You can find its address in the Deco app: More, Advanced, LAN IP.\n" +
        "Check that this computer is on the Deco's network.",
    );
  }
  const def = found.find((r) => r.ip === saved)?.ip ?? found[0]?.ip ?? saved;
  return askText(io, "Deco address", def, (v) =>
    isIpv4(v) ? undefined : "Please type an address like 192.168.68.1.",
  );
}

async function askHost(
  deps: SetupDeps,
  decoIp: string | undefined,
  saved: string | undefined,
): Promise<string> {
  const { io } = deps;
  io.say(
    "\nWho should be able to open the panel?\n" +
      "  1) Only this computer\n" +
      "  2) Phones and other devices at home too",
  );
  const def = saved !== undefined && !isLoopback(saved) && saved !== "0.0.0.0" ? 2 : 1;
  if ((await choose(io, "Choose 1 or 2", 2, def)) === 1) return "127.0.0.1";

  const choices = hostChoices(deps.nets(), decoIp);
  if (choices.length === 0) {
    io.say(
      "This computer has no home network address right now, so only this computer can open the\n" +
        "panel. Connect to your network and run setup again to change that.",
    );
    return "127.0.0.1";
  }
  let host = choices[0]!.ip;
  if (choices.length > 1) {
    io.say("\nWhich address of this computer should other devices use?");
    choices.forEach((c, i) => io.say(`  ${i + 1}) ${c.ip} (${c.name})`));
    const savedAt = choices.findIndex((c) => c.ip === saved);
    const n = await choose(io, "Choose a number", choices.length, savedAt === -1 ? 1 : savedAt + 1);
    host = choices[n - 1]!.ip;
  } else io.say(`Other devices will use ${host}.`);
  if (deps.platform === "win32") {
    io.say(
      "Windows: if the firewall asks, allow access on private networks, and set your Wi-Fi\n" +
        "network to Private in Windows Settings, or your phone cannot reach the panel.",
    );
  }
  return host;
}

const unwritable = (value: string): string | undefined =>
  quoteValue(value) === undefined
    ? "The settings file cannot hold this: it mixes ' with $, # or \\ (or \" with those). " +
      "Change that password first, then run setup again."
    : undefined;

export type SetupResult = "saved" | "unchanged";

export async function runSetup(deps: SetupDeps): Promise<SetupResult> {
  const { io, folder } = deps;
  const envPath = join(folder, ".env");
  const existing = read(envPath);
  io.say("Deco Panel setup. Press Ctrl+C at any time to stop without changing anything.");
  if (existing !== undefined) {
    io.say(`\nThere is already a settings file: ${envPath}`);
    if (!(await askYes(io, "Change it?", true))) {
      io.say("Nothing was changed.");
      return "unchanged";
    }
  }
  const saved: Record<string, string | undefined> = parseEnv(existing ?? "");
  const set = (key: string) => (saved[key]?.trim() ? saved[key] : undefined);

  // The last answer decides the default; a saved password only when there is none.
  const startMode = read(join(folder, START_MODE_FILE));
  const wasLive = modeFromStartMode(startMode) === "live";
  const live = await askLive(deps, startMode === undefined ? !!set("DECO_PASSWORD") : wasLive);

  const updates: Record<string, string> = {};
  // Changes tried out on the demo must not follow silently to the real Deco.
  const writesOn = set("DECO_WRITES")?.trim() ?? "off";
  if (live && !wasLive && writesOn !== "off") {
    io.say(`\nThe panel may now change these settings: ${writesOn}.`);
    if (!(await askYes(io, "Allow that on your real Deco too?", false))) {
      updates.DECO_WRITES = "off";
    }
  }
  if (live) {
    updates.DECO_HOST = await askDecoAddress(deps, set("DECO_HOST"));
    io.say("\nThe TP-Link ID that owns your Deco network (the one the Deco app is signed in to).");
    const email = set("DECO_EMAIL");
    updates.DECO_EMAIL = await askText(
      io,
      "TP-Link ID email",
      email === EXAMPLE_EMAIL ? undefined : email,
      (v) =>
        /^[^\s@]+@[^\s@]+$/.test(v) ? unwritable(v) : "Please type the email address of the ID.",
    );
    io.say(
      "\nIts password. It is checked only by your Deco on the home network: the panel never\n" +
        "sends it to TP-Link's cloud. A wrong one locks the panel's Deco login for at least\n" +
        "15 minutes, so type it carefully. Nothing shows while you type.",
    );
    const password = await askSecret(
      io,
      "TP-Link ID password",
      set("DECO_PASSWORD") !== undefined,
      (v) => (v === "" ? "Please type the password." : unwritable(v)),
    );
    if (password !== undefined) updates.DECO_PASSWORD = password;
  }

  io.say(
    "\nNow make up a password for the panel itself. This is not your TP-Link password.\n" +
      `At least ${MIN_PANEL_PASSWORD} characters.`,
  );
  const panel = await askSecret(
    io,
    "New panel password",
    set("PANEL_PASSWORD_HASH") !== undefined,
    (v) =>
      v.length < MIN_PANEL_PASSWORD
        ? `Please use at least ${MIN_PANEL_PASSWORD} characters.`
        : undefined,
  );
  if (panel !== undefined) updates.PANEL_PASSWORD_HASH = await hashPassword(panel);

  updates.HOST = await askHost(deps, updates.DECO_HOST, set("HOST"));
  // Always: a live panel is chosen by start-mode or compose.live.yaml, never by .env.
  updates.DECO_MODE = "fake";
  if (!set("SESSION_SECRET")) updates.SESSION_SECRET = randomBytes(32).toString("base64url");
  if (!set("TZ")) {
    // A container's clock is usually UTC, whatever the zone of the home it runs in.
    const zone =
      deps.docker && /^(?:(?:Etc\/)?(?:UTC|UCT|GMT|Unknown))?$/.test(deps.timeZone ?? "")
        ? await askTimeZone(io)
        : deps.timeZone;
    if (zone) updates.TZ = zone;
  }

  const base = existing ?? read(deps.templatePath) ?? "DECO_WRITES=off\n";
  const env = updateEnv(base, updates);
  // Going live is always the last step, leaving it the first: a failure in between is the demo.
  const saveMode = () => {
    if (!deps.docker) writeAtomic(join(folder, START_MODE_FILE), `${live ? "live" : "fake"}\n`);
  };
  if (!live) saveMode();
  writeAtomic(envPath, env);
  if (live) saveMode();

  // In a container the path is the mount, which the user never sees.
  const where = deps.docker ? ".env in this folder" : envPath;
  io.say(`\nSaved ${where}. It holds your passwords: do not share it.`);
  const next: string[] = [];
  if (deps.docker) {
    next.push(
      live
        ? "Start the panel: docker compose -f compose.yaml -f compose.live.yaml up -d"
        : "Start the panel: docker compose up -d",
    );
  } else if (deps.startHint) next.push(deps.startHint);
  if (!isLoopback(updates.HOST)) {
    next.push(
      "Tip: in the Deco app, reserve this computer's address (Address Reservation) so it stays " +
        "the same.",
    );
  }
  const writes = parseEnv(env).DECO_WRITES?.trim() || "off";
  if (live) {
    next.push(
      writes === "off"
        ? "Changes to the Deco are off (DECO_WRITES=off): see docs/settings.md."
        : `Changes to the Deco stay on for: ${writes} (DECO_WRITES, see docs/settings.md).`,
    );
  }
  const port = set("PORT") ?? "47780";
  next.push(`Open http://${updates.HOST}:${port} and sign in with your panel password.`);
  io.say(`\nWhat next\n${next.map((n) => `  - ${n}`).join("\n")}`);
  return "saved";
}
