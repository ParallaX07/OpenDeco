// @vitest-environment jsdom
import type { FirewallView } from "@shared/schemas/ipv6";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { FirewallList } from "./FirewallList";

afterEach(cleanup);

const view = (over: Partial<FirewallView> = {}): FirewallView => ({
  readAt: 1,
  stale: false,
  ipv6Enabled: true,
  limit: 32,
  canEdit: false,
  rules: [{ id: "7", ip: "2001:db8::10", port: 8080, protocol: "tcp", name: "web" }],
  read: { firewall_list: [] },
  ...over,
});

describe("FirewallList", () => {
  it("remove and add work while IPv6 is on and writes are on", () => {
    const onRemove = vi.fn();
    render(
      <FirewallList
        view={view()}
        writesOn
        onAdd={() => {}}
        onRemove={onRemove}
        onEdit={() => {}}
      />,
    );
    expect(screen.getByTestId("firewall-reason").textContent).toBe("1 of 32 rules");
    fireEvent.click(screen.getByRole("button", { name: "Remove web" }));
    expect(onRemove).toHaveBeenCalledWith(expect.objectContaining({ id: "7", name: "web" }));
    expect((screen.getByRole("button", { name: /Add a rule/ }) as HTMLButtonElement).disabled).toBe(
      false,
    );
  });

  it("remove and add are disabled, with the reason, while IPv6 is off", () => {
    const onRemove = vi.fn();
    render(
      <FirewallList
        view={view({ ipv6Enabled: false })}
        writesOn
        onAdd={() => {}}
        onRemove={onRemove}
        onEdit={() => {}}
      />,
    );
    const remove = screen.getByRole("button", { name: "Remove web" }) as HTMLButtonElement;
    expect(remove.disabled).toBe(true);
    fireEvent.click(remove);
    expect(onRemove).not.toHaveBeenCalled();
    expect((screen.getByRole("button", { name: /Add a rule/ }) as HTMLButtonElement).disabled).toBe(
      true,
    );
    expect(screen.getByTestId("firewall-reason").textContent).toContain("IPv6 is off");
  });

  it("is read-only while the ipv6-firewall writes are off", () => {
    render(
      <FirewallList
        view={view()}
        writesOn={false}
        onAdd={() => {}}
        onRemove={() => {}}
        onEdit={() => {}}
      />,
    );
    expect((screen.getByRole("button", { name: "Remove web" }) as HTMLButtonElement).disabled).toBe(
      true,
    );
    expect(screen.getByTestId("writes-off-note")).toBeTruthy();
    expect((screen.getByRole("button", { name: /Add a rule/ }) as HTMLButtonElement).disabled).toBe(
      true,
    );
  });

  it("names the device a rule points at, however the address is written", () => {
    const clients = [{ name: "NAS", ip: "2001:db8::10", type: "computer" as const }];
    const rules = [
      { id: "1", ip: "2001:DB8:0:0::10", port: 53, protocol: "all", name: "dns" },
      { id: "2", ip: "2001:db8::99", port: 22, protocol: "tcp", name: "ssh" },
    ];
    render(
      <FirewallList
        view={view({ rules })}
        writesOn
        clients={clients}
        onAdd={() => {}}
        onRemove={() => {}}
        onEdit={() => {}}
      />,
    );
    const text = screen.getByRole("region", { name: "Firewall Rules" }).textContent;
    expect(text).toContain("NAS · port 53 · All");
    expect(text).toContain("sshport 22 · TCP");
  });

  const list = (over: Partial<FirewallView>, writesOn = true, onEdit = vi.fn()) => {
    render(
      <FirewallList
        view={view(over)}
        writesOn={writesOn}
        onAdd={() => {}}
        onRemove={() => {}}
        onEdit={onEdit}
      />,
    );
    return onEdit;
  };
  const editButton = () => screen.queryByRole("button", { name: /^Edit/ });

  it("opens a rule for editing, also when the list is full", () => {
    const onEdit = list({ canEdit: true, limit: 1 });
    fireEvent.click(screen.getByRole("button", { name: "Edit web" }));
    expect(onEdit).toHaveBeenCalledWith(expect.objectContaining({ id: "7" }));
  });

  it.each([
    ["editing is not verified", { canEdit: false }, true],
    ["writes are off", { canEdit: true }, false],
    ["IPv6 is off", { canEdit: true, ipv6Enabled: false }, true],
  ])("has no edit button while %s", (_, over, writesOn) => {
    list(over, writesOn);
    expect(editButton()).toBeNull();
    expect(screen.getByRole("button", { name: "Remove web" })).toBeTruthy();
  });

  it.each([
    { port: "80-90", protocol: "tcp" },
    { port: 80, protocol: "icmp" },
  ])("cannot edit a rule with port $port and protocol $protocol", (odd) => {
    list({
      canEdit: true,
      rules: [{ id: "7", ip: "2001:db8::10", name: "web", ...odd }],
    });
    expect(editButton()).toBeNull();
    expect(screen.getByRole("button", { name: "Remove web" })).toBeTruthy();
  });
});
