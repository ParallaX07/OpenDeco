import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { parseEnv as parseDotEnv } from "node:util";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";
import { verifyPassword } from "../auth/password.ts";
import type { TdpInfo } from "../deco/tdp.ts";
import { envSchema, parseEnv } from "../env.ts";
import type { HostNet } from "../gate/lanBody.ts";
import {
  decoCandidates,
  fallbackHost,
  homeNets,
  hostChoices,
  modeFromStartMode,
} from "./choices.ts";
import { quoteValue, updateEnv } from "./envFile.ts";
import { Cancelled, readHidden, type Io } from "./prompt.ts";
import { askWrites } from "./writes.ts";
import { SETUP_AREAS, WRITE_AREAS } from "../../shared/writeAreas.ts";
import { runSetup, START_MODE_FILE, type SetupDeps } from "./wizard.ts";

const template = join(import.meta.dirname, "..", "..", "..", ".env.example");
const net = (name: string, ip: string, mask = "255.255.255.0"): HostNet => ({ name, ip, mask });
const WIFI = net("Wi-Fi", "192.168.68.20", "255.255.252.0");
const WSL = net("vEthernet (WSL)", "172.20.0.1", "255.255.240.0");
const TAILSCALE = net("Tailscale", "100.101.102.103", "255.255.255.255");
const LINK_LOCAL = net("Ethernet", "169.254.3.4", "255.255.0.0");

let folder: string;
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "setup-"));
});
afterEach(() => rmSync(folder, { recursive: true, force: true }));

// Answers in order. `null` cancels, as Ctrl+C does.
function scripted(answers: (string | null)[]) {
  const asked: string[] = [];
  const said: string[] = [];
  const next = async (q: string) => {
    asked.push(q);
    const a = answers.shift();
    if (a === null) throw new Cancelled();
    if (a === undefined) throw new Error(`no answer scripted for: ${q}`);
    return a;
  };
  const io: Io = { say: (t) => void said.push(t), ask: next, askHidden: next };
  return { io, asked, said, left: answers, text: () => said.join("\n") };
}

function setup(answers: (string | null)[], more: Partial<SetupDeps> = {}) {
  const script = scripted(answers);
  const probed: string[] = [];
  const run = runSetup({
    folder,
    templatePath: template,
    docker: false,
    platform: "linux",
    io: script.io,
    discover: async (ip) => {
      probed.push(ip);
      return ip === "192.168.68.1" ? ({ model: "M4" } as TdpInfo) : null;
    },
    nets: () => [WIFI],
    timeZone: "Europe/London",
    ...more,
  });
  return { run, probed, ...script };
}

const envFile = () => parseDotEnv(readFileSync(join(folder, ".env"), "utf8"));
const startMode = () => readFileSync(join(folder, START_MODE_FILE), "utf8");

describe("quoting", () => {
  it.each([
    "plain",
    "has space",
    "pa$$word",
    "a#b",
    'say "hi"',
    "it's",
    'it\'s "x"',
    "back\\slash",
    "C:\\new\\n",
    " padded ",
    "`tick",
    "a=b",
  ])("%s reads back exactly", (v) => {
    expect(parseDotEnv(updateEnv("", { K: v })).K).toBe(v);
  });

  it("uses literal single quotes, which Compose does not interpolate", () => {
    expect(quoteValue("pa$word #1")).toBe("'pa$word #1'");
  });

  it("refuses what neither form can hold, without naming the value", () => {
    for (const v of ["it's $5", 'it\'s "#" $1', "a\nb", "'$"]) {
      expect(quoteValue(v), v).toBeUndefined();
      expect(() => updateEnv("", { DECO_PASSWORD: v })).toThrow(/^DECO_PASSWORD cannot/);
    }
  });

  it("changes only the given keys, keeping comments, order and line ends", () => {
    const before = "# note\r\nA=1\r\nB='x y'\r\n# B=old\r\nB=2\r\n";
    expect(updateEnv(before, { B: "3", C: "4" })).toBe(
      "# note\r\nA=1\r\nB=3\r\n# B=old\r\nC=4\r\n",
    );
  });
});

describe("address choices", () => {
  const all = [TAILSCALE, WSL, LINK_LOCAL, WIFI, net("lo", "127.0.0.1")];

  it("offers only home addresses, real adapters first", () => {
    expect(homeNets(all).map((n) => n.ip)).toEqual(["192.168.68.20", "172.20.0.1"]);
  });

  it("probes only the Deco default and the first address of each home network", () => {
    expect(decoCandidates([net("x", "192.168.69.5", "255.255.252.0")])).toEqual(["192.168.68.1"]);
    expect(decoCandidates(all)).toEqual(["192.168.68.1", "172.20.0.1"]);
  });

  it("prefers the address in the Deco's network", () => {
    expect(hostChoices(all, "192.168.68.1").map((n) => n.ip)).toEqual(["192.168.68.20"]);
    expect(hostChoices(all, "10.0.0.1")).toHaveLength(2);
    expect(hostChoices(all, undefined)).toHaveLength(2);
  });

  it("goes live for exactly one word", () => {
    expect(modeFromStartMode("live\r\n")).toBe("live");
    for (const t of [undefined, "", "LIVE", "live!", "live fake", "fake"]) {
      expect(modeFromStartMode(t), t).toBe("fake");
    }
  });

  it("follows a changed address only when it is unambiguous", () => {
    expect(fallbackHost("192.168.68.9", [WIFI])).toBe("192.168.68.20");
    expect(fallbackHost("192.168.68.20", [WIFI])).toBeUndefined();
    expect(fallbackHost("192.168.68.9", [WIFI, net("e", "192.168.68.21")])).toBeUndefined();
    expect(fallbackHost("192.168.1.9", [WIFI])).toBeUndefined();
    expect(fallbackHost("127.0.0.1", [net("x", "127.0.0.5")])).toBeUndefined();
    expect(fallbackHost("0.0.0.0", [WIFI])).toBeUndefined();
  });
});

describe("hidden input", () => {
  it("reads one line, with backspace, and Ctrl+C cancels", async () => {
    const input = Object.assign(new PassThrough(), { setRawMode: () => {} });
    const out: string[] = [];
    const output = { write: (t: string) => out.push(t) };
    const typed = readHidden("Password: ", input, output);
    input.write("abx\bc d\r");
    await expect(typed).resolves.toBe("abc d");
    expect(out.join("")).toBe("Password: \n");
    const cancelled = readHidden("Password: ", input, output);
    input.write("ab\u0003");
    await expect(cancelled).rejects.toThrow(Cancelled);
  });
});

describe("the wizard", () => {
  it("sets up the demo without sending anything", async () => {
    const s = setup(["", "", "panel-pass-1", "panel-pass-1", ""]);
    await expect(s.run).resolves.toBe("saved");
    expect(s.probed).toEqual([]);
    expect(startMode()).toBe("fake\n");
    const env = envFile();
    expect(env).toMatchObject({ HOST: "127.0.0.1", DECO_WRITES: "off" });
    expect(env).not.toHaveProperty("DECO_MODE");
    expect(parseEnv(env).DECO_MODE).toBe("fake");
    expect(env.TZ).toBe("Europe/London");
    expect(env.SESSION_SECRET!.length).toBeGreaterThan(30);
    await expect(verifyPassword("panel-pass-1", env.PANEL_PASSWORD_HASH!)).resolves.toBe(true);
    expect(() => parseEnv({ ...env, NODE_ENV: "production" })).not.toThrow();
    expect(s.text()).toMatch(/Open http:\/\/127\.0\.0\.1:47780 and sign in[^\n]*$/);
    expect(s.text()).not.toContain("panel-pass-1");
    expect(readdirSync(folder).toSorted()).toEqual([".env", START_MODE_FILE]);
  });

  it("sets up a real Deco, re-asking what is wrong, and never puts live in .env", async () => {
    const password = "p$ss #w\\rd";
    const s = setup(
      [
        "7",
        "2",
        "deco.local",
        "",
        "not-an-email",
        "me@example.org",
        "",
        password,
        "typo",
        password,
        password,
        "",
        "short",
        "panel-pass-1",
        "panel-pass-1",
        "2",
      ],
      { platform: "win32" },
    );
    await expect(s.run).resolves.toBe("saved");
    expect(s.left).toEqual([]);
    expect(s.probed).toEqual(["192.168.68.1"]);
    expect(s.asked).toContain("Deco address [192.168.68.1]: ");
    expect(envFile()).toMatchObject({
      DECO_HOST: "192.168.68.1",
      DECO_EMAIL: "me@example.org",
      DECO_PASSWORD: password,
      HOST: "192.168.68.20",
    });
    expect(startMode()).toBe("live\n");
    expect(s.text()).toContain("Found M4 at 192.168.68.1.");
    expect(s.text()).toContain("Private");
    expect(s.text()).not.toContain(password);
  });

  it("asks which address when several could do", async () => {
    const s = setup(["1", "", "panel-pass-1", "panel-pass-1", "2", "2"], {
      nets: () => [WSL, TAILSCALE, WIFI],
    });
    await s.run;
    expect(s.text()).toContain("1) 192.168.68.20 (Wi-Fi)");
    expect(envFile().HOST).toBe("172.20.0.1");
  });

  it("updates an existing .env only where it asked", async () => {
    writeFileSync(
      join(folder, ".env"),
      "\uFEFF# mine\nDECO_PASSWORD='old $secret'\nDECO_EMAIL=me@example.org\n" +
        "PANEL_PASSWORD_HASH=scrypt:1\nSESSION_SECRET=keep\nTZ=Asia/Dhaka\nPORT=5000\n" +
        "DECO_MODE=live\nDECO_WRITES=eco\nDECO_WRITES_FOR=live\n",
    );
    // All defaults. No start-mode, as in Docker: the file itself says the answer was for the real Deco.
    const s = setup(["", "", "", "", "", "", "", "1"]);
    await expect(s.run).resolves.toBe("saved");
    expect(envFile()).toEqual({
      DECO_PASSWORD: "old $secret",
      DECO_EMAIL: "me@example.org",
      PANEL_PASSWORD_HASH: "scrypt:1",
      SESSION_SECRET: "keep",
      TZ: "Asia/Dhaka",
      PORT: "5000",
      DECO_MODE: "fake",
      DECO_WRITES: "eco",
      DECO_WRITES_FOR: "live",
      DECO_HOST: "192.168.68.1",
      HOST: "127.0.0.1",
    });
    expect(readFileSync(join(folder, ".env"), "utf8")).toMatch(/^# mine\n/);
    expect(s.text()).toContain("There is already a settings file");
    expect(s.text()).toContain(":5000");
    expect(s.text()).toContain("5) Keep what is allowed now: eco");
    expect(s.text()).toContain("Before your first change");
    expect(s.text()).toContain("still waiting for Keep Changes or Revert");
  });

  it("lets a saved demo choice, not a saved password, decide the default", async () => {
    writeFileSync(
      join(folder, ".env"),
      "DECO_PASSWORD=x\nPANEL_PASSWORD_HASH=h\nDECO_WRITES=wan\n",
    );
    writeFileSync(join(folder, START_MODE_FILE), "fake\n");
    await setup(["", "", "", "", ""]).run;
    expect(startMode()).toBe("fake\n");
    expect(envFile().DECO_WRITES).toBe("wan");
  });

  it("turns changes off when going from the demo to the real Deco, unless chosen again", async () => {
    writeFileSync(
      join(folder, ".env"),
      "DECO_EMAIL=me@example.org\nDECO_PASSWORD=x\nPANEL_PASSWORD_HASH=h\nDECO_WRITES=wan\n",
    );
    writeFileSync(join(folder, START_MODE_FILE), "fake\n");
    const s = setup(["", "2", "", "", "", "", "", ""]);
    await s.run;
    expect(s.asked).toContain("Choose 1 to 4 [1]: ");
    expect(startMode()).toBe("live\n");
    expect(envFile().DECO_WRITES).toBe("off");

    // Already real: Enter keeps them.
    writeFileSync(
      join(folder, ".env"),
      "DECO_EMAIL=me@example.org\nDECO_PASSWORD=x\nPANEL_PASSWORD_HASH=h\nDECO_WRITES=led\n",
    );
    await setup(["", "", "", "", "", "", "", ""]).run;
    expect(startMode()).toBe("live\n");
    expect(envFile().DECO_WRITES).toBe("led");
  });

  it("offers only the demo on a Mac", async () => {
    writeFileSync(join(folder, ".env"), "DECO_PASSWORD=x\nPANEL_PASSWORD_HASH=h\n");
    writeFileSync(join(folder, START_MODE_FILE), "live\n");
    const s = setup(["", "", "", ""], { platform: "darwin" });
    await s.run;
    expect(s.probed).toEqual([]);
    expect(startMode()).toBe("fake\n");
  });

  it("leaves an existing .env alone when told no", async () => {
    writeFileSync(join(folder, ".env"), "A=1\n");
    await expect(setup(["n"]).run).resolves.toBe("unchanged");
    expect(readFileSync(join(folder, ".env"), "utf8")).toBe("A=1\n");
    expect(existsSync(join(folder, START_MODE_FILE))).toBe(false);
  });

  it("writes nothing when cancelled at the last question", async () => {
    const s = setup([
      "2",
      "",
      "me@example.org",
      "secret",
      "secret",
      "",
      "panel-pass-1",
      "panel-pass-1",
      null,
    ]);
    await expect(s.run).rejects.toThrow(Cancelled);
    expect(readdirSync(folder)).toEqual([]);
  });

  it("refuses a Deco password the file cannot hold and asks again", async () => {
    const s = setup([
      "2",
      "",
      "me@example.org",
      "a'$b",
      "fine",
      "fine",
      "",
      "panel-pass-1",
      "panel-pass-1",
      "1",
    ]);
    await s.run;
    expect(envFile().DECO_PASSWORD).toBe("fine");
    expect(s.text()).toContain("cannot hold this");
  });

  it("with --docker prints the compose command and writes no start-mode", async () => {
    const demo = setup(["1", "", "panel-pass-1", "panel-pass-1", "1"], { docker: true });
    await demo.run;
    expect(demo.text()).toContain("Start the panel: docker compose up -d");
    expect(existsSync(join(folder, START_MODE_FILE))).toBe(false);
    rmSync(join(folder, ".env"));

    // In a container the clock says UTC: it asks for the zone.
    const live = setup(
      [
        "2",
        "",
        "me@example.org",
        "s",
        "s",
        "",
        "panel-pass-1",
        "panel-pass-1",
        "1",
        "Mars/Base",
        "europe/london",
      ],
      { docker: true, timeZone: "UTC" },
    );
    await live.run;
    expect(live.text()).toContain("docker compose -f compose.yaml -f compose.live.yaml up -d");
    expect(envFile()).toMatchObject({ TZ: "Europe/London" });
    expect(envFile()).not.toHaveProperty("DECO_MODE");
    expect(existsSync(join(folder, START_MODE_FILE))).toBe(false);
  });

  it("keeps UTC on Enter, and starts from nothing without a template", async () => {
    const s = setup(["1", "", "panel-pass-1", "panel-pass-1", "1", ""], {
      docker: true,
      timeZone: "UTC",
      templatePath: join(folder, "missing"),
    });
    await s.run;
    expect(envFile()).toMatchObject({ TZ: "UTC", DECO_WRITES: "off" });
  });
});

describe("what the panel may change", () => {
  const ask = async (
    answers: string[],
    saved: string | undefined,
    live: boolean,
    fresh: boolean,
  ) => {
    const s = scripted(answers);
    const value = await askWrites(s.io, saved, live, fresh);
    expect(s.left).toEqual([]);
    return value;
  };

  it("changes nothing on Enter, and always when the real Deco is new", async () => {
    expect(await ask([""], undefined, true, true)).toBe("off");
    expect(await ask([""], "off", true, false)).toBe("off");
    expect(await ask([""], SETUP_AREAS.join(","), true, true)).toBe("off");
    expect(await ask([""], "led,wan", true, true)).toBe("off");
  });

  it("keeps the saved answer on Enter otherwise", async () => {
    expect(await ask([""], "led, WAN", true, false)).toBe("led,wan");
    expect(await ask([""], "led,led,clients,nodes", true, false)).toBe("led,clients,nodes");
    // Names the server would refuse to start with are dropped.
    expect(await ask([""], "led,typo", true, false)).toBe("led");
  });

  it("everyday has nothing that can cut Wi-Fi or the internet", async () => {
    expect(await ask(["2"], "off", true, true)).toBe("led,clients,nodes,reservations");
  });

  it("asks once more before allowing everything on the real Deco", async () => {
    expect(await ask(["3", "", "1"], "off", true, true)).toBe("off");
    expect(await ask(["3", "y"], "off", true, true)).toBe(SETUP_AREAS.join(","));
    expect(await ask(["3"], "off", false, false)).toBe(SETUP_AREAS.join(","));
  });

  it("one by one: Enter means no, or as saved", async () => {
    const enter = SETUP_AREAS.map(() => "");
    expect(await ask(["4", ...enter], "led", true, true)).toBe("off");
    expect(await ask(["4", ...enter], "led,wan", true, false)).toBe("led,wan");
    expect(await ask(["4", "y", ...enter.slice(1)], "off", true, true)).toBe("led");
  });

  it("what was allowed on the demo stays off when Compose or systemd goes live", async () => {
    await setup(["1", "3", "panel-pass-1", "panel-pass-1", "1"], { docker: true }).run;
    const env = envFile();
    expect(parseEnv(env).DECO_WRITES).toEqual([...SETUP_AREAS]);
    expect(parseEnv({ ...env, DECO_MODE: "live" }).DECO_WRITES).toEqual([]);
    // Chosen for the real Deco, or written by hand: as listed.
    for (const DECO_WRITES_FOR of ["live", ""]) {
      const live = parseEnv({ DECO_WRITES: "led", DECO_WRITES_FOR, DECO_MODE: "live" });
      expect(live.DECO_WRITES).toEqual(["led"]);
    }
  });

  it("writes only what the server accepts", () => {
    expect(parseEnv({ DECO_WRITES: SETUP_AREAS.join(",") }).DECO_WRITES).toEqual([...SETUP_AREAS]);
  });
});

describe(".env.example", () => {
  const text = readFileSync(template, "utf8");

  it("names every write area", () => {
    const listed: string[] = text.match(/[a-z][a-z0-9-]*/g) ?? [];
    expect(WRITE_AREAS.filter((a) => !listed.includes(a))).toEqual([]);
  });

  it("names every setting the server reads", () => {
    // DECO_MODE is left out on purpose: the server refuses `live` in this file.
    const keys = Object.keys(envSchema.shape).filter((k) => k !== "DECO_MODE");
    expect(keys.filter((k) => !new RegExp(`^(?:# )?${k}=`, "m").test(text))).toEqual([]);
  });

  it("is still valid with the optional lines switched on", () => {
    const all = text.replaceAll(/^# (?=[A-Z][A-Z0-9_]+=)/gm, "");
    expect(() => parseEnv(parseDotEnv(all))).not.toThrow();
  });
});
