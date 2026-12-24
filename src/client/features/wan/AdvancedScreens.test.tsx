// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { IptvScreen, MacCloneScreen, WanPortScreen } from "./AdvancedScreens";
import { activeProfile, IPTV_PROFILE_GROUPS } from "./iptvProfiles";

const base = { readAt: 0, stale: false, writable: { ok: true, reason: null }, version: "v" };
const views = {
  mac: {
    ...base,
    enabled: true,
    cloneMode: "connected_device",
    mac: "AA-BB-CC-DD-EE-02",
    devices: [{ mac: "aa:bb:cc:dd:ee:02", name: "Old router" }],
  },
  port: {
    ...base,
    mode: "fixed",
    fixedPort: 1,
    linkedPort: 1,
    ports: [
      { port: 0, isIptv: true, speedMbps: null },
      { port: 1, isIptv: false, speedMbps: 1000 },
    ],
  },
  iptv: {
    ...base,
    iptvEnabled: true,
    mode: "bridge",
    vlanId: "0",
    vlanPriority: "0",
    portMode: "WAN",
    vlanEnabled: false,
    vlanSupported: false,
    vlanIptvEnabled: false,
    profile: "Malaysia-Maxis 1" as string | null,
    iptvMode: null as string | null,
    internetVlanId: "621" as string | null,
    internetVlanPriority: "0" as string | null,
    iptvVlanId: "0" as string | null,
    iptvVlanPriority: "0" as string | null,
    canWriteOff: true,
  },
};
const q = (data: unknown) => ({ data, isPending: false, error: null });
vi.mock("./useWan", () => ({
  useMacClone: () => q(views.mac),
  useWanPort: () => q(views.port),
  useIptv: () => q(views.iptv),
}));
vi.mock("@/components/PageHeader", () => ({ SubPageBar: () => null }));

afterEach(cleanup);

describe("view-only WAN screens", () => {
  it.each([
    ["MAC Clone", MacCloneScreen],
    ["WAN Port", WanPortScreen],
    ["IPTV/VLAN", IptvScreen],
  ])("%s has no switch, field or save button", (_, Screen) => {
    const { container } = render(<Screen />);
    expect(screen.getByText("View only. Change this in the Deco app.")).toBeTruthy();
    expect(screen.queryByRole("switch")).toBeNull();
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.queryByRole("button", { name: /save|apply|turn off|write/i })).toBeNull();
    expect(container.querySelector("form")).toBeNull();
  });

  it("MAC Clone names the device whose MAC is cloned", () => {
    render(<MacCloneScreen />);
    expect(screen.getByText("Old router")).toBeTruthy();
    expect(screen.getByText("Connected device")).toBeTruthy();
  });

  it("WAN Port gives each port's speed and role", () => {
    render(<WanPortScreen />);
    expect(screen.getByText("No link · LAN · IPTV")).toBeTruthy();
    expect(screen.getByText("1000 Mbps · WAN")).toBeTruthy();
    expect(screen.getByText(/cable must be in port 1/)).toBeTruthy();
  });

  it("IPTV/VLAN lists the 24 providers, Bridge and Custom, and marks the active one", () => {
    render(<IptvScreen />);
    fireEvent.click(screen.getByRole("button", { name: "ISP profiles" }));
    expect(IPTV_PROFILE_GROUPS.flatMap((g) => g.profiles)).toHaveLength(26);
    expect(screen.getByText("Internet 621/0 · IPTV 823/0")).toBeTruthy();
    expect(screen.getAllByText("Active")).toHaveLength(1);
    expect(activeProfile("Malaysia-Maxis 1")).toBe("Maxis 1");
    expect(activeProfile("maxis 1")).toBe("Maxis 1");
    expect(activeProfile("New Zealand UFB")).toBe("UFB/Spark fibre");
    expect(activeProfile("normal")).toBeNull();
    expect(activeProfile(null)).toBeNull();
  });

  it("IPTV/VLAN shows the profile and each VLAN's ID and priority while on", () => {
    const { container } = render(<IptvScreen />);
    expect(container.textContent).toContain("ISP ProfileMalaysia-Maxis 1");
    expect(container.textContent).toContain("Internet VLAN ID621");
    expect(container.textContent).toContain("Internet VLAN Priority0");
  });

  it("IPTV/VLAN while off says None and leaves the zero IDs out", () => {
    const before = views.iptv;
    views.iptv = { ...before, iptvEnabled: false, profile: null, internetVlanId: "0" };
    const { container } = render(<IptvScreen />);
    views.iptv = before;
    expect(container.textContent).toContain("ISP ProfileNone");
    expect(container.textContent).not.toMatch(/VLAN (ID|Priority)/);
  });

  it("IPTV/VLAN calls the app's customised profile Custom", () => {
    const before = views.iptv;
    views.iptv = { ...before, profile: "Customized Internet VLAN ID" };
    const { container } = render(<IptvScreen />);
    views.iptv = before;
    expect(container.textContent).toContain("ISP ProfileCustom");
  });
});
