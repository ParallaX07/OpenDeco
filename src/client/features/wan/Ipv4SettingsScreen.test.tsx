// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { Ipv4SettingsScreen } from "./Ipv4SettingsScreen";

const settings = {
  connectionType: "pppoe",
  ip: "",
  mask: "",
  gateway: "",
  autoDns: false,
  dns1: "192.0.2.1",
  dns2: "",
  mtu: 1480,
  username: "isp-user",
};
const mutate = vi.fn();
const pppoe = { service: { enabled: true, serviceName: "isp-svc", concentratorName: "" } };
vi.mock("./useWan", () => ({
  useSaveIpv4: () => ({ mutate, isPending: false }),
  useIpv4: () => ({
    isPending: false,
    isError: false,
    data: {
      readAt: 0,
      stale: false,
      settings,
      pppoeService: pppoe.service,
      settingsNote: null,
      status: { connectionType: "pppoe" },
      writable: { settings: { ok: true, reason: null }, mtu: { ok: true, reason: null } },
      ipv6FollowsAccount: false,
      version: "v",
    },
  }),
}));
vi.mock("@/hooks/useStatus", () => ({ useStatus: () => ({ data: { writes: ["wan"] } }) }));
vi.mock("@/components/PageHeader", () => ({ SubPageBar: () => null }));

afterEach(cleanup);

describe("IPv4 Internet Settings", () => {
  it("shows type, account and MTU as information and sends them back unchanged", async () => {
    render(<Ipv4SettingsScreen />);
    expect(screen.getByText("isp-user")).toBeTruthy();
    expect(screen.getByText("1480")).toBeTruthy();
    expect(screen.getByText("Not shown")).toBeTruthy();
    expect(screen.getByText("isp-svc")).toBeTruthy();
    expect(screen.getByText("Access Concentrator Name")).toBeTruthy();
    expect(screen.getAllByText("Not set")).toHaveLength(1);
    expect(screen.queryByLabelText("Username")).toBeNull();
    expect(screen.queryByLabelText("Password")).toBeNull();
    expect(screen.queryByLabelText("MTU Size")).toBeNull();
    expect(screen.queryByRole("button", { name: /Connection Type/ })).toBeNull();

    fireEvent.change(screen.getByLabelText("Primary DNS"), { target: { value: "192.0.2.53" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(screen.getByRole("dialog")).toBeTruthy());
    fireEvent.change(screen.getByLabelText(/to confirm/), { target: { value: "wan" } });
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
    expect(mutate).toHaveBeenCalledWith({
      kind: "settings",
      settings: { ...settings, dns1: "192.0.2.53", password: "" },
      confirm: "wan",
    });
  });

  it("reads Not set for both while the Deco has them off", () => {
    const before = pppoe.service;
    pppoe.service = { ...before, enabled: false };
    render(<Ipv4SettingsScreen />);
    pppoe.service = before;
    expect(screen.queryByText("isp-svc")).toBeNull();
    expect(screen.getAllByText("Not set")).toHaveLength(2);
  });
});
