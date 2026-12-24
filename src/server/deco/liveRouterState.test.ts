import { join } from "node:path";
import { describe, expect, it } from "vite-plus/test";
import { recordedDns } from "../../../scripts/live/dhcp.ts";
import { recordedSwitch } from "../../../scripts/live/lan.ts";
import { recordedLocation, recordedSchedule } from "../../../scripts/live/nodes.ts";
import { readRouterState, ROUTER_STATE_FILE } from "../../../scripts/live/lib/routerState.ts";

const example = join(import.meta.dirname, "../../../docs/router-state.example.md");

describe("router state file", () => {
  it("defaults to the private file, never the example", () => {
    expect(ROUTER_STATE_FILE).toMatch(/[/\\]data[/\\]router-state\.md$/);
  });

  it("refuses when the file is missing and names the example", () => {
    expect(() => readRouterState(join(import.meta.dirname, "no-such-file.md"))).toThrow(
      /router-state\.example\.md.*nothing sent/,
    );
  });

  it("the example has every row the live scripts read", () => {
    const state = readRouterState(example);
    for (const row of [
      "UPNP state",
      "SIP ALG state",
      "Main network 2.4 GHz",
      "Main network 5 GHz",
      "Guest local access",
      "Guest bandwidth limit",
      "IoT Network",
      "ECO Mode",
      "Wi-Fi Schedule",
      "Monthly Report",
      "QoS",
    ]) {
      expect(recordedSwitch(state, row), row).toBeTypeOf("boolean");
    }
    expect(recordedLocation(state)).toBeDefined();
    expect(recordedSchedule(state)).toBeDefined();
    expect(recordedDns(state)).toBeDefined();
  });
});
