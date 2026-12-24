// @vitest-environment jsdom
import { IPV6_FIREWALL_CONFIRM, type FirewallView } from "@shared/schemas/ipv6";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { RuleFlow } from "./FirewallDialogs";
import { RemoveRuleConfirm } from "./RemoveRuleConfirm";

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
  it.each(["all", "tcp", "udp"])("has no Deco app warning for a %s rule", async (protocol) => {
    open(protocol);
    const dialog = await screen.findByRole("dialog");
    expect(dialog.textContent).toContain("web will stop accepting connections");
    expect(dialog.textContent).not.toContain("Deco app");
  });

  it("warns that a protocol the panel can't add needs the Deco app to put back", async () => {
    open("icmp");
    const dialog = await screen.findByRole("dialog");
    expect(dialog.textContent).toContain("can't add ICMP rules");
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

describe("RuleFlow: Select from Clients", () => {
  const clients = [
    { name: "Device-1", ip: "2001:db8::4", type: "computer" as const },
    { name: "Device-2", ip: "2001:db8::6", type: "phone" as const },
  ];
  const add = (props: { clients?: typeof clients; clientsFailed?: boolean }) => {
    const onConfirm = vi.fn();
    render(
      <RuleFlow
        open
        onOpenChange={() => {}}
        pending={false}
        clients={props.clients}
        clientsFailed={props.clientsFailed ?? false}
        onConfirm={onConfirm}
      />,
    );
    return onConfirm;
  };
  const type = (label: string, value: string) =>
    fireEvent.change(screen.getByLabelText(label), { target: { value } });
  const submit = async () => {
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    const word = await screen.findByRole("button", { name: "Add rule" });
    fireEvent.change(screen.getByRole("textbox"), { target: { value: IPV6_FIREWALL_CONFIRM } });
    fireEvent.click(word);
  };

  it("fills the address, keeps what was typed and submits the picked one", async () => {
    const onConfirm = add({ clients });
    await screen.findByRole("dialog");
    type("Service Name", "web");
    type("Port", "8080");
    fireEvent.click(screen.getByRole("button", { name: "Select from Clients" }));
    const row = await screen.findByRole("radio", { name: /Device-2/ });
    // The list takes the form's place: one sheet, one title, no second close button.
    expect(screen.getAllByRole("dialog", { hidden: true })).toHaveLength(1);
    expect(screen.queryByRole("button", { name: "Close" })).toBeNull();
    expect(screen.getByRole("button", { name: "Back" })).toBeTruthy();
    fireEvent.click(row);
    expect(screen.getByLabelText<HTMLInputElement>("Internal IP").value).toBe("2001:db8::6");
    expect(screen.getByLabelText<HTMLInputElement>("Service Name").value).toBe("web");
    expect(screen.getByLabelText<HTMLInputElement>("Port").value).toBe("8080");
    await submit();
    expect(onConfirm).toHaveBeenCalledWith(
      { name: "web", ip: "2001:db8::6", port: 8080, protocol: "tcp" },
      IPV6_FIREWALL_CONFIRM,
    );
  });

  it("says so when the list can't be read, and typing still works", async () => {
    const onConfirm = add({ clientsFailed: true });
    await screen.findByRole("dialog");
    fireEvent.click(screen.getByRole("button", { name: "Select from Clients" }));
    expect(await screen.findByText(/You can still type the address/)).toBeTruthy();
    fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
    await waitFor(() => expect(screen.queryByText(/You can still type/)).toBeNull());
    type("Service Name", "web");
    type("Internal IP", "2001:db8::10");
    type("Port", "8080");
    await submit();
    expect(onConfirm).toHaveBeenCalledWith(
      expect.objectContaining({ ip: "2001:db8::10" }),
      IPV6_FIREWALL_CONFIRM,
    );
  });
});

describe("RuleFlow: Service Type and Protocol", () => {
  const add = () => {
    const onConfirm = vi.fn();
    render(
      <RuleFlow
        open
        onOpenChange={() => {}}
        pending={false}
        clients={[]}
        clientsFailed={false}
        onConfirm={onConfirm}
      />,
    );
    return onConfirm;
  };
  const value = (label: string) => screen.getByLabelText<HTMLInputElement>(label).value;
  const type = (label: string, v: string) => {
    fireEvent.change(screen.getByLabelText(label), { target: { value: v } });
    fireEvent.blur(screen.getByLabelText(label));
  };
  const serviceType = () => screen.getByRole("button", { name: /Service Type/ }).textContent;
  const pick = async (name: RegExp) => {
    fireEvent.click(screen.getByRole("button", { name: /Service Type/ }));
    fireEvent.click(await screen.findByRole("radio", { name }));
    await waitFor(() => expect(screen.queryByRole("radio", { name })).toBeNull());
  };
  const pressed = (name: string) =>
    screen.getByRole("button", { name }).getAttribute("aria-pressed");

  it("starts as Custom with TCP, and a preset fills name, port and protocol", async () => {
    add();
    await screen.findByRole("dialog");
    expect(serviceType()).toContain("Custom");
    expect(pressed("TCP")).toBe("true");
    await pick(/^DNS/);
    expect([value("Service Name"), value("Port")]).toEqual(["DNS", "53"]);
    expect(pressed("All")).toBe("true");
    expect(serviceType()).toContain("DNS");
    // A preset's name is replaced by the next preset's; Custom keeps everything.
    await pick(/^SSH/);
    expect([value("Service Name"), value("Port")]).toEqual(["SSH", "22"]);
    await pick(/^Custom/);
    expect([value("Service Name"), value("Port")]).toEqual(["SSH", "22"]);
  });

  it("a preset keeps a name the user typed", async () => {
    add();
    await screen.findByRole("dialog");
    type("Service Name", "game box");
    await pick(/^HTTPS/);
    expect([value("Service Name"), value("Port")]).toEqual(["game box", "443"]);
  });

  it("a typed preset port sets its protocol and only fills an empty name", async () => {
    add();
    await screen.findByRole("dialog");
    type("Port", "53");
    expect(value("Service Name")).toBe("DNS");
    expect(pressed("All")).toBe("true");
    type("Service Name", "mine");
    type("Port", "80");
    expect(value("Service Name")).toBe("mine");
    expect(pressed("TCP")).toBe("true");
    expect(serviceType()).toContain("HTTP");
    // The type follows the form: another protocol makes it Custom.
    fireEvent.click(screen.getByRole("button", { name: "UDP" }));
    expect(serviceType()).toContain("Custom");
    // A chosen protocol is never replaced by a typed port's own.
    type("Port", "53");
    expect(pressed("UDP")).toBe("true");
  });

  it("sends the chosen protocol and nothing about the service type", async () => {
    const onConfirm = add();
    await screen.findByRole("dialog");
    type("Service Name", "web");
    type("Internal IP", "2001:db8::10");
    type("Port", "8080");
    fireEvent.click(screen.getByRole("button", { name: "All" }));
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    const button = await screen.findByRole("button", { name: "Add rule" });
    expect(screen.getByRole("dialog").textContent).toContain("TCP and UDP port 8080");
    fireEvent.change(screen.getByRole("textbox"), { target: { value: IPV6_FIREWALL_CONFIRM } });
    fireEvent.click(button);
    expect(onConfirm).toHaveBeenCalledWith(
      { name: "web", ip: "2001:db8::10", port: 8080, protocol: "all" },
      IPV6_FIREWALL_CONFIRM,
    );
  });
});

describe("RuleFlow: editing a rule", () => {
  const open = () => {
    const onConfirm = vi.fn();
    render(
      <RuleFlow
        open
        editing={rule("tcp")}
        onOpenChange={() => {}}
        pending={false}
        clients={[]}
        clientsFailed={false}
        onConfirm={onConfirm}
      />,
    );
    return onConfirm;
  };
  const next = () => screen.getByRole<HTMLButtonElement>("button", { name: "Continue" });
  const port = (v: string) =>
    fireEvent.change(screen.getByLabelText("Port"), { target: { value: v } });

  it("is prefilled and Continue waits for a change", async () => {
    open();
    await screen.findByRole("dialog", { name: "Edit Firewall Rule" });
    expect(screen.getByLabelText<HTMLInputElement>("Service Name").value).toBe("web");
    expect(screen.getByLabelText<HTMLInputElement>("Port").value).toBe("57352");
    expect(next().disabled).toBe(true);
    port("81");
    expect(next().disabled).toBe(false);
    port("57352");
    expect(next().disabled).toBe(true);
  });

  it("shows only what changed, old and new, and sends after the typed word", async () => {
    const onConfirm = open();
    await screen.findByRole("dialog");
    port("81");
    fireEvent.click(screen.getByRole("button", { name: "UDP" }));
    fireEvent.click(next());
    const button = await screen.findByRole("button", { name: "Change rule" });
    const text = screen.getByRole("dialog").textContent;
    expect(text).toContain("TCP port 57352 on 2001:db8::10 becomes UDP port 81.");
    expect(text).toContain("2001:db8::10 will accept connections from the internet over IPv6.");
    expect(text).not.toContain("The name");
    fireEvent.change(screen.getByRole("textbox"), { target: { value: IPV6_FIREWALL_CONFIRM } });
    fireEvent.click(button);
    expect(onConfirm).toHaveBeenCalledWith(
      { name: "web", ip: "2001:db8::10", port: 81, protocol: "udp" },
      IPV6_FIREWALL_CONFIRM,
    );
  });
});
