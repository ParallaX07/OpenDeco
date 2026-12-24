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
  rules: [{ id: "7", ip: "2001:db8::10", port: 8080, protocol: "tcp", name: "web" }],
  read: { firewall_list: [] },
  ...over,
});

describe("FirewallList", () => {
  it("remove and add work while IPv6 is on and writes are on", () => {
    const onRemove = vi.fn();
    render(<FirewallList view={view()} writesOn onAdd={() => {}} onRemove={onRemove} />);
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
    render(<FirewallList view={view()} writesOn={false} onAdd={() => {}} onRemove={() => {}} />);
    expect((screen.getByRole("button", { name: "Remove web" }) as HTMLButtonElement).disabled).toBe(
      true,
    );
    expect(screen.getByTestId("firewall-reason").textContent).toContain("switched off");
  });
});
