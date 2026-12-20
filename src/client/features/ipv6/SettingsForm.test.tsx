// @vitest-environment jsdom
import {
  IPV6_OFF_NOTE,
  IPV6_ON_WARNING,
  type Ipv6Settings,
  type Ipv6View,
} from "@shared/schemas/ipv6";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { SettingsForm } from "./SettingsForm";

afterEach(cleanup);

const settings: Ipv6Settings = {
  enabled: false,
  connectionType: "pppoev6",
  syncIpv4Account: true,
  getAddrType: "auto",
  prefixDelegation: true,
  autoDns: true,
  dns1: "",
  dns2: "",
  assignedType: "slaac",
};

const view = (enabled: boolean) =>
  ({
    enabled,
    settings: { ...settings, enabled },
    // What IPv6 last ran with, offered when it is turned on.
    seed: { ...settings, enabled: true },
  }) as unknown as Ipv6View & {
    settings: Ipv6Settings;
  };

const mount = (enabled: boolean) =>
  render(<SettingsForm view={view(enabled)} writesOn pending={false} onSave={() => {}} />);

const flipAndSave = async () => {
  fireEvent.click(screen.getByRole("switch", { name: "IPv6" }));
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(screen.getByRole("dialog")).toBeTruthy());
};

describe("SettingsForm: turning IPv6 on or off", () => {
  it("turning IPv6 on is allowed and the confirmation names the 19 Dec 2026 outage", async () => {
    mount(false);
    expect(screen.getByRole("switch", { name: "IPv6" }).getAttribute("aria-disabled")).not.toBe(
      "true",
    );
    await flipAndSave();
    expect(screen.getByTestId("ipv6-on-warning").textContent).toContain(IPV6_ON_WARNING);
    expect(IPV6_ON_WARNING).toContain("19 Dec 2026");
    expect(screen.queryByTestId("ipv6-off-note")).toBeNull();
  });

  it("turning IPv6 off says no automatic revert turns it back on", async () => {
    mount(true);
    await flipAndSave();
    expect(screen.getByTestId("ipv6-off-note").textContent).toBe(IPV6_OFF_NOTE);
    expect(screen.queryByTestId("ipv6-on-warning")).toBeNull();
  });
});
