// @vitest-environment jsdom
import type { PortForwardingView } from "@shared/schemas/portForwarding";
import type { StaticRoutesView } from "@shared/schemas/staticRoutes";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { RuleList } from "./PortForwardingScreen";
import { RouteList } from "./StaticRoutingScreen";

afterEach(cleanup);

const meta = { readAt: 1, stale: false, writable: { ok: true, reason: null } };
const pf: PortForwardingView = {
  ...meta,
  maxCount: 2,
  lan: { ip: "192.168.68.1", mask: "255.255.255.0" },
  rules: [
    {
      id: "1",
      name: "Web",
      protocol: "tcp",
      externalPort: "8080",
      internalIp: "192.168.68.20",
      internalPort: "80",
    },
  ],
};
const noop = () => {};

describe("RuleList", () => {
  it("removes a rule and locks everything while writes are off", () => {
    const onRemove = vi.fn();
    const { rerender } = render(
      <RuleList
        view={pf}
        writesOn
        pending={false}
        onAdd={noop}
        onEdit={noop}
        onRemove={onRemove}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Remove Web" }));
    expect(onRemove).toHaveBeenCalledWith(pf.rules[0]);
    rerender(
      <RuleList
        view={pf}
        writesOn={false}
        pending={false}
        onAdd={noop}
        onEdit={noop}
        onRemove={onRemove}
      />,
    );
    expect((screen.getByRole("button", { name: "Remove Web" }) as HTMLButtonElement).disabled).toBe(
      true,
    );
    expect((screen.getByRole("button", { name: /Add/ }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("disables Add when the list is full", () => {
    const full = { ...pf, maxCount: 1 };
    render(
      <RuleList view={full} writesOn pending={false} onAdd={noop} onEdit={noop} onRemove={noop} />,
    );
    expect((screen.getByRole("button", { name: /Add/ }) as HTMLButtonElement).disabled).toBe(true);
  });
});

describe("RouteList", () => {
  it("shows the route and locks it while writes are off", () => {
    const view: StaticRoutesView = {
      ...meta,
      maxCount: 8,
      lan: null,
      system: null,
      routes: [
        {
          id: "1",
          name: "Lab",
          ip: "10.1.0.0",
          mask: "255.255.0.0",
          gateway: "192.168.68.2",
          interface: "lan",
          enabled: true,
        },
      ],
    };
    render(
      <RouteList
        view={view}
        writesOn={false}
        pending={false}
        onAdd={noop}
        onEdit={noop}
        onRemove={noop}
      />,
    );
    expect(document.body.textContent).toContain("10.1.0.0 / 255.255.0.0 via 192.168.68.2");
    expect((screen.getByRole("button", { name: "Edit Lab" }) as HTMLButtonElement).disabled).toBe(
      true,
    );
  });
});
