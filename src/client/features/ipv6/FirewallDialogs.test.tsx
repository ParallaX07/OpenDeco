// @vitest-environment jsdom
import { IPV6_FIREWALL_CONFIRM, type FirewallView } from "@shared/schemas/ipv6";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { RemoveRuleConfirm } from "./FirewallDialogs";

afterEach(cleanup);

const rule = (protocol: string): FirewallView["rules"][number] => ({
  id: "7",
  ip: "2001:db8::10",
  port: 57352,
  protocol,
  name: "web",
});

const open = (protocol: string, onConfirm = vi.fn()) =>
  render(
    <RemoveRuleConfirm
      target={rule(protocol)}
      onClose={() => {}}
      pending={false}
      onConfirm={onConfirm}
    />,
  );

describe("RemoveRuleConfirm", () => {
  it("warns that an ALL rule can only be put back with the Deco app", async () => {
    open("all");
    const dialog = await screen.findByRole("dialog");
    expect(dialog.textContent).toContain("The panel can only add TCP rules");
    expect(dialog.textContent).toContain("putting this ALL rule back needs the Deco app");
  });

  it("has no such warning for a TCP rule", async () => {
    open("tcp");
    const dialog = await screen.findByRole("dialog");
    expect(dialog.textContent).toContain("web will stop accepting connections");
    expect(dialog.textContent).not.toContain("Deco app");
  });

  it("confirms only once the word is typed, with the rule id and the word", async () => {
    const onConfirm = vi.fn();
    open("tcp", onConfirm);
    const button = await screen.findByRole<HTMLButtonElement>("button", { name: "Remove rule" });
    const input = screen.getByRole("textbox");
    fireEvent.change(input, { target: { value: "ipv6" } });
    expect(button.disabled).toBe(true);
    fireEvent.click(button);
    expect(onConfirm).not.toHaveBeenCalled();
    fireEvent.change(input, { target: { value: IPV6_FIREWALL_CONFIRM } });
    fireEvent.click(button);
    expect(onConfirm).toHaveBeenCalledWith("7", "ipv6-firewall");
  });
});
