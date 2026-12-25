// The setup's question about DECO_WRITES: which settings the panel may change.
// It writes the names out, never "all", so a later version cannot switch on more.

import { SETUP_AREAS, WRITE_AREAS, type SetupArea } from "../../shared/writeAreas.ts";
import type { Io } from "./prompt.ts";
import { askYes, choose } from "./questions.ts";

const LABEL: Record<SetupArea, string> = {
  led: "The Decos' lights",
  clients: "Devices: names, blocking, priority",
  nodes: "The Decos' names and places",
  reservations: "Address reservations",
  eco: "ECO Mode",
  qos: "QoS speeds",
  optimization: "Network Optimization (Wi-Fi drops for a few minutes)",
  wifi: "Wi-Fi: names, passwords, guest and IoT network",
  "ipv6-firewall": "IPv6 firewall rules",
  nat: "Port forwarding, UPnP",
  routes: "Static routes",
  reboot: "Restarting a satellite Deco",
  lan: "DHCP server (a mistake can cut your network)",
  wan: "Internet connection (a mistake can cut your internet)",
  ipv6: "IPv6 (a mistake can cut your internet)",
};

const EVERYDAY: SetupArea[] = ["led", "clients", "nodes", "reservations"];

const same = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((n) => b.includes(n));

// `saved` is the DECO_WRITES value now. With `fresh` (the real Deco for the first time, or
// not known) it is never the default and not offered. Returns the new value.
export async function askWrites(
  io: Io,
  saved: string | undefined,
  live: boolean,
  fresh: boolean,
): Promise<string> {
  const listed = (saved ?? "").split(",").map((n) => n.trim().toLowerCase());
  const names = [...new Set(listed)].filter((n) => (WRITE_AREAS as readonly string[]).includes(n));
  const presets: (readonly string[])[] = [[], EVERYDAY, SETUP_AREAS];
  const at = presets.findIndex((p) => same(p, names));
  const keep = at === -1 && !fresh;
  const def = fresh ? 1 : keep ? 5 : at + 1;

  for (;;) {
    io.say(
      `\nWhat may the panel change${live ? " on your Deco" : ""}? You can change this answer later.\n` +
        (live ? "" : "In the demo nothing real changes.\n") +
        "  1) Nothing, only look around (best to start with)\n" +
        "  2) Everyday things: lights, names, blocking and priority of devices, address reservations\n" +
        "  3) Everything it can, also Wi-Fi and the internet connection\n" +
        "  4) Let me choose one by one" +
        (keep ? `\n  5) Keep what is allowed now: ${names.join(", ")}` : ""),
    );
    const n = await choose(io, `Choose 1 to ${keep ? 5 : 4}`, keep ? 5 : 4, def);
    if (n === 5) return names.join(",");
    if (n === 4) {
      const picked: string[] = [];
      for (const area of SETUP_AREAS) {
        if (await askYes(io, `  ${LABEL[area]}?`, !fresh && names.includes(area)))
          picked.push(area);
      }
      return picked.join(",") || "off";
    }
    if (n === 3 && live) {
      io.say(
        "\nThis includes settings that can cut your Wi-Fi or internet if they are wrong. The panel\n" +
          "asks again before the riskiest ones, but some Wi-Fi switches act at once and can drop\n" +
          "Wi-Fi for a moment.",
      );
      if (!(await askYes(io, "Allow everything?", false))) continue;
    }
    return presets[n - 1]!.join(",") || "off";
  }
}
