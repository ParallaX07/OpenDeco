import { describe, expect, it } from "vite-plus/test";
import { runConnectivityCheck, type Probe } from "./connectivity.ts";
import { loadFixtures } from "../../deco/fake/fixtures.ts";

const internet = loadFixtures().reads.get(0x400c) as Record<string, any>;
const probe = (pingOk: boolean | "unavailable", resolve: boolean): Probe & { pinged: string[] } => {
  const pinged: string[] = [];
  return {
    pinged,
    ping: async (h) => (
      pinged.push(h),
      pingOk === "unavailable" ? "unavailable" : pingOk ? "reply" : "no_reply"
    ),
    resolve: async () => resolve,
  };
};
const withV4 = (patch: Record<string, unknown>) => ({
  ...internet,
  ipv4: { ...internet.ipv4, ...patch },
});
const status = (r: Awaited<ReturnType<typeof runConnectivityCheck>>) =>
  Object.fromEntries(r.steps.map((s) => [s.step, s.status]));

describe("runConnectivityCheck", () => {
  it("passes when the Deco is online, addressed, and both probes answer", async () => {
    const p = probe(true, true);
    const r = await runConnectivityCheck({ readInternet: async () => internet, probe: p });
    expect(r.ok).toBe(true);
    expect(status(r)).toEqual({
      deco_internet: "pass",
      wan_address: "pass",
      gateway_ping: "pass",
      dns: "pass",
    });
    expect(p.pinged).toEqual(["203.0.113.3"]);
  });

  it("fails when the Deco reports offline", async () => {
    const r = await runConnectivityCheck({
      readInternet: async () => withV4({ inet_status: "offline", dial_status: "disconnected" }),
      probe: probe(true, true),
    });
    expect(r.ok).toBe(false);
    expect(status(r).deco_internet).toBe("fail");
  });

  it("a missing WAN IP fails and skips the ping", async () => {
    const p = probe(true, true);
    const r = await runConnectivityCheck({
      readInternet: async () => withV4({ ip_info: {} }),
      probe: p,
    });
    expect(status(r)).toMatchObject({ wan_address: "fail", gateway_ping: "skipped" });
    expect(p.pinged).toEqual([]);
  });

  it("a failed ping is a warning for PPPoE and a failure for a plain gateway", async () => {
    const pppoe = await runConnectivityCheck({
      readInternet: async () => internet,
      probe: probe(false, true),
    });
    expect(pppoe.ok).toBe(true);
    expect(status(pppoe).gateway_ping).toBe("warn");
    const dhcp = await runConnectivityCheck({
      readInternet: async () => withV4({ connect_type: "dhcp" }),
      probe: probe(false, true),
    });
    expect(dhcp.ok).toBe(false);
  });

  it("an unreadable Deco is unknown, not a failure; the probes still run", async () => {
    const r = await runConnectivityCheck({
      readInternet: async () => {
        throw new Error("port shut");
      },
      probe: probe(true, true),
    });
    expect(r.ok).toBe(true);
    expect(status(r)).toMatchObject({ deco_internet: "unknown", dns: "pass" });
  });

  it("a host that cannot ping skips the step instead of failing a plain gateway", async () => {
    const r = await runConnectivityCheck({
      readInternet: async () => withV4({ connect_type: "dhcp" }),
      probe: probe("unavailable", true),
    });
    expect(r.ok).toBe(true);
    expect(status(r).gateway_ping).toBe("skipped");
  });

  it("a failed DNS lookup fails; a failed Deco read still runs the probes", async () => {
    const r = await runConnectivityCheck({
      readInternet: async () => {
        throw new Error("port shut");
      },
      probe: probe(true, false),
    });
    expect(r.ok).toBe(false);
    expect(status(r)).toMatchObject({
      deco_internet: "unknown",
      wan_address: "unknown",
      dns: "fail",
    });
  });
});
