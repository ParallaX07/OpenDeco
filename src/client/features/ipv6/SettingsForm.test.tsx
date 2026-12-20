// @vitest-environment jsdom
import {
  IPV6_BRIDGE_WARNING,
  IPV6_OFF_NOTE,
  IPV6_ON_WARNING,
  IPV6_OWN_ACCOUNT_WARNING,
  type Ipv6Settings,
  type Ipv6View,
} from "@shared/schemas/ipv6";
import { ipv6AutoRevertNote } from "@shared/cadence";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { SettingsForm } from "./SettingsForm";

afterEach(cleanup);

const settings: Ipv6Settings = {
  enabled: false,
  connectionType: "pppoev6",
  syncIpv4Account: true,
  username: "",
  password: "",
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
  it("turning IPv6 on is allowed and the confirmation names the 19 and 20 Dec 2026 outages", async () => {
    mount(false);
    expect(screen.getByRole("switch", { name: "IPv6" }).getAttribute("aria-disabled")).not.toBe(
      "true",
    );
    await flipAndSave();
    expect(screen.getByTestId("ipv6-on-warning").textContent).toContain(IPV6_ON_WARNING);
    expect(IPV6_ON_WARNING).toContain("19 and 20 Dec 2026");
    expect(screen.queryByTestId("ipv6-off-note")).toBeNull();
  });

  it("turning IPv6 off says no automatic revert turns it back on", async () => {
    mount(true);
    await flipAndSave();
    expect(screen.getByTestId("ipv6-off-note").textContent).toBe(IPV6_OFF_NOTE);
    expect(screen.queryByTestId("ipv6-on-warning")).toBeNull();
  });
});

describe("SettingsForm: untested settings (amendment 2026-12-20)", () => {
  const mountOn = () => {
    const onSave = vi.fn();
    render(<SettingsForm view={view(true)} writesOn pending={false} onSave={onSave} />);
    return onSave;
  };
  const word = () => screen.getByLabelText(/to confirm/) as HTMLInputElement;
  const apply = () => screen.getByRole("button", { name: "Apply" }) as HTMLButtonElement;

  it("names the untested settings and needs the box ticked before the word is accepted", async () => {
    const onSave = mountOn();
    fireEvent.click(screen.getByRole("switch", { name: "Prefix Delegation" }));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(screen.getByRole("dialog")).toBeTruthy());
    expect(screen.getByTestId("ipv6-untested").textContent).toContain(
      "Untested on your Deco: Prefix Delegation: Off",
    );
    expect(word().disabled).toBe(true);
    fireEvent.change(word(), { target: { value: "ipv6" } });
    expect(apply().disabled).toBe(true);
    fireEvent.click(screen.getByRole("checkbox", { name: "Send untested settings" }));
    await waitFor(() => expect(word().disabled).toBe(false));
    fireEvent.change(word(), { target: { value: "ipv6" } });
    expect(apply().disabled).toBe(false);
    fireEvent.click(apply());
    expect(onSave).toHaveBeenCalledWith(
      expect.objectContaining({ prefixDelegation: false }),
      "ipv6",
      true,
    );
  });

  it("a tested change shows no alert or box and is sent without acceptUnverified", async () => {
    const onSave = mountOn();
    fireEvent.click(screen.getByRole("switch", { name: "IPv6" }));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(screen.getByRole("dialog")).toBeTruthy());
    expect(screen.queryByTestId("ipv6-untested")).toBeNull();
    expect(screen.queryByRole("checkbox")).toBeNull();
    fireEvent.change(word(), { target: { value: "ipv6" } });
    fireEvent.click(apply());
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ enabled: false }), "ipv6", false);
  });

  it("Sync IPv4 Account off asks for its own Username and a masked Password", async () => {
    const onSave = mountOn();
    fireEvent.click(screen.getByRole("switch", { name: "Sync IPv4 Account" }));
    const user = screen.getByLabelText("Username") as HTMLInputElement;
    const pass = screen.getByLabelText("Password") as HTMLInputElement;
    expect(pass.type).toBe("password");
    expect(pass.value).toBe("");
    fireEvent.change(decided { target: { value: "isp-user" } });
    // No password while the Deco has none for IPv6: refused before the dialog.
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.change(pass, { target: { value: "pppoe-pass-zz" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(screen.getByRole("dialog")).toBeTruthy());
    expect(screen.getByTestId("ipv6-untested").textContent).toContain("Sync IPv4 Account: Off");
    // A login the panel cannot check: the ISP may block the account, IPv4 included.
    expect(screen.getByTestId("ipv6-own-account-warning").textContent).toBe(
      IPV6_OWN_ACCOUNT_WARNING,
    );
    expect(IPV6_OWN_ACCOUNT_WARNING).toMatch(/block the PPPoE account.*IPv4 down.*can't undo/);
    expect(screen.queryByTestId("ipv6-bridge-warning")).toBeNull();
    // The summary never shows the password itself.
    expect(screen.getByRole("dialog").textContent).not.toContain("pppoe-pass-zz");
    expect(onSave).not.toHaveBeenCalled();
  });

  it("Bridge says LAN devices may be reachable from the internet over IPv6", async () => {
    const bridge = {
      enabled: false,
      settings: { ...settings },
      seed: { ...settings, enabled: true, connectionType: "bridge" },
    } as unknown as Ipv6View & { settings: Ipv6Settings };
    render(<SettingsForm view={bridge} writesOn pending={false} onSave={() => {}} />);
    await flipAndSave();
    expect(screen.getByTestId("ipv6-bridge-warning").textContent).toBe(IPV6_BRIDGE_WARNING);
    expect(IPV6_BRIDGE_WARNING).toMatch(/reachable from the internet over IPv6.*IPv6 firewall/);
    expect(screen.queryByTestId("ipv6-own-account-warning")).toBeNull();
  });
});

describe("SettingsForm: the rollback windows the dialog quotes match the body", () => {
  // The Deco runs PPPoE IPv6 with its own account already.
  const running = {
    enabled: true,
    settings: { ...settings, enabled: true, syncIpv4Account: false, username: "old-user" },
    seed: null,
  } as unknown as Ipv6View & { settings: Ipv6Settings };
  const open = async () => {
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(screen.getByRole("dialog")).toBeTruthy());
    return screen.getByRole("dialog").textContent ?? "";
  };

  it("a changed username alone sends user_info: the generic 90/30 s windows", async () => {
    render(<SettingsForm view={running} writesOn pending={false} onSave={() => {}} />);
    fireEvent.change(screen.getByLabelText("Username"), { target: { value: "new-user" } });
    const text = await open();
    expect(text).toContain(ipv6AutoRevertNote(true));
    expect(text).toContain("within 90 seconds");
  });

  it("no login change sends no user_info: the IPv6 windows", async () => {
    render(<SettingsForm view={running} writesOn pending={false} onSave={() => {}} />);
    fireEvent.click(screen.getByRole("switch", { name: "Prefix Delegation" }));
    const text = await open();
    expect(text).toContain(ipv6AutoRevertNote(false));
    expect(text).toContain("within 180 seconds");
  });
});
