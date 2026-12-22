// Replays the M4's WAN cable pull (22 Dec 2026, read-only run, docs/protocol/diagnostics.md):
// link_status stayed "plugged" throughout, the Deco stopped answering for a moment, and the
// satellite moved to Wi-Fi. Fixtures: variants/*.cable_out.json and diag_samples.cable_pull.json.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vite-plus/test";
import { FIXTURES_DIR, loadFixtures } from "../../deco/fake/fixtures.ts";
import type { RouterPort } from "../../deco/port.ts";
import { getEntry } from "../../deco/registry.ts";
import { limits } from "../../limits.ts";
import type { DiagSample } from "../../repos/diagSamplesRepo.ts";
import { stubSession } from "../../testing/panel.ts";
import type { DiagnosticsProbe, PingStats } from "../connectivity/connectivity.ts";
import { createReads } from "../reads.ts";
import { createDiagnostics } from "./diagnostics.ts";
import { deriveOutages } from "./historyOutages.ts";

const variant = (file: string): any =>
  JSON.parse(readFileSync(join(FIXTURES_DIR, "variants", file), "utf8"));
const fx = loadFixtures();

type Deco = "healthy" | "cable_out" | "cable_out_early" | "silent";
type Lan = "up" | "lost";
type Wan = "up" | "down";

function setup() {
  let clock = 1_000_000_000_000;
  const now = () => clock;
  const world: { deco: Deco; lan: Lan; wan: Wan } = { deco: "healthy", lan: "up", wan: "up" };
  const asked: string[] = [];
  const port: RouterPort = {
    async read(name) {
      asked.push(name);
      if (world.deco === "silent") throw new Error("timed out");
      const early = world.deco === "cable_out_early";
      const out = world.deco === "cable_out" || early;
      if (name === "IPV6_GET") return variant("0x4006_IPV6_GET.off.json");
      if (out && name === "INTERNET_GET") {
        const v = variant("0x400c_INTERNET_GET.cable_out.json");
        if (early) v.ipv4.error_code = 1;
        return v;
      }
      if (out && name === "DEVICE_LIST_GET") {
        const v = variant("0x400f_DEVICE_LIST_GET.cable_out.json");
        if (early) for (const d of v.device_list) d.inet_error_msg = "with_ip_pppoe";
        return v;
      }
      const value: any = structuredClone(fx.reads.get(getEntry(name)!.opcode));
      // The satellite on Wi-Fi with a weak signal, as its own list entry says.
      if (out && name === "DEVICE_SIGNAL_LEVEL_LIST_GET") {
        for (const d of value.device_list) d.signal_level = 1;
      }
      return value;
    },
    write: async () => {
      throw new Error("diagnostics never writes");
    },
  };
  const stats = (answers: boolean): PingStats => ({
    status: "ok",
    sent: 5,
    received: answers ? 5 : 0,
    lossPct: answers ? 0 : 100,
    rttMinMs: answers ? 1 : null,
    rttAvgMs: answers ? 1 : null,
    rttMaxMs: answers ? 1 : null,
    tooBig: false,
    mtu: null,
    noRoute: false,
  });
  const probe: DiagnosticsProbe = {
    ping: async () => "reply",
    resolve: async () => true,
    pingStats: async (host) =>
      stats(world.lan === "up" && (host === "192.168.68.1" || world.wan === "up")),
    tracepath: async () => ({ status: "unavailable" }),
    lookup: async () =>
      world.wan === "up"
        ? { status: "ok", ms: 5, addresses: 1, code: null }
        : { status: "fail", ms: null, addresses: 0, code: "ETIMEOUT" },
    icmpMode: async () => "datagram",
  };
  const reads = createReads({ port, session: stubSession(), now });
  const diagnostics = createDiagnostics({
    reads,
    probe,
    hostNets: () => [{ name: "eth0", ip: "192.168.68.20", mask: "255.255.255.0" }],
    targets: { publicV4: ["1.1.1.1", "8.8.8.8"], publicV6: [], dnsName: "example.com" },
    decoHost: "192.168.68.1",
    now,
  });
  return {
    world,
    asked,
    // A minute or so later: past the gap between runs, well inside the slow reads' cache time.
    async run(next: Partial<typeof world> = {}) {
      clock += 90_000;
      Object.assign(world, next);
      asked.length = 0;
      return diagnostics.run();
    },
  };
}

describe("diagnostics over the cable pull", () => {
  it("healthy, then cable out with the Deco silent, then no reply from the ISP, then recovered", async () => {
    const s = setup();
    expect((await s.run()).verdict.title).toBe("Everything checked is working");

    // 16:15:02: no ping reply, and every earlier read says all is well.
    const silent = await s.run({ deco: "silent", lan: "lost", wan: "down" });
    expect(silent.verdict).toMatchObject({
      outcome: "problem",
      layer: "deco_lan",
      title: "The Deco can't be reached from this computer",
    });
    expect(silent.verdict.advice[0]).toMatch(/Wait a minute and run again/);
    expect(silent.routerStale).toBe(true);
    for (const id of ["wan_port", "wan_session", "node_2"]) {
      const c = silent.checks.find((x) => x.id === id)!;
      expect(c.status, id).toBe("unknown");
      expect(c.evidence, id).toMatch(/^Older reading, 2 min before this run: /);
    }
    // One unanswered read: the other five are not queued behind it.
    expect(s.asked).toEqual(["INTERNET_GET"]);

    // 16:16:46: the Deco answers again and says the PPPoE server does not.
    const cut = await s.run({ deco: "cable_out", lan: "up" });
    expect(cut.verdict).toMatchObject({
      outcome: "problem",
      layer: "pppoe",
      title: "The Deco gets no reply from your ISP",
    });
    expect(cut.verdict.advice[0]).toMatch(/cable between the ONU and the main Deco/);
    const port = cut.checks.find((c) => c.id === "wan_port")!;
    expect(port.status).toBe("unknown");
    expect(port.evidence).toMatch(/reports its WAN port as connected.*cable pulled out/);
    // The satellite on weak Wi-Fi is a warning in the list, not the headline.
    expect(cut.checks.find((c) => c.id === "node_2")?.status).toBe("warn");

    // 16:19:31: read again, not served from the cache of the outage.
    const back = await s.run({ deco: "healthy", wan: "up" });
    expect(back.verdict.title).toBe("Everything checked is working");
    expect(s.asked).toHaveLength(6);
    expect(back.routerStale).toBe(false);
  });

  it("about 90 s in, before the Deco says there is no reply, the cable still comes first", async () => {
    // Second pull, 22 Dec 2026 16:34:18: error_code 1, with_ip_pppoe, no WAN IP.
    const r = await setup().run({ deco: "cable_out_early", wan: "down" });
    expect(r.verdict).toMatchObject({ layer: "pppoe", title: "No internet session" });
    expect(r.verdict.advice[0]).toMatch(/cable between the ONU and the main Deco/);
    expect(r.checks.find((c) => c.id === "wan_port")?.status).toBe("unknown");
  });

  it("an unanswered read while pings work shows the old offline state without judging it", async () => {
    const s = setup();
    await s.run({ deco: "cable_out", wan: "down" });
    const r = await s.run({ deco: "silent", wan: "up" });
    expect(r.verdict.title).toBe("The Deco's status can't be read right now");
    expect(r.checks.find((c) => c.id === "wan_session")).toMatchObject({ status: "unknown" });
  });
});

describe("Connection History over the cable pull", () => {
  const samples = variant("diag_samples.cable_pull.json") as DiagSample[];
  const outagesOf = (rows: DiagSample[]) =>
    deriveOutages(rows, {
      intervalMs: limits.diagHistoryIntervalMs,
      gapMs: limits.diagHistoryGapMs,
      now: rows.at(-1)!.ts,
    }).outages;

  it("is one outage, named after what the Deco said rather than its first sample", () => {
    expect(outagesOf(samples)).toMatchObject([
      {
        start: samples[1]!.ts,
        end: samples[5]!.ts,
        layer: "pppoe",
        cause: "No internet session",
        source: "deco_offline",
      },
    ]);
  });
});
