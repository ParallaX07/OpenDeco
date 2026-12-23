// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { makeClient, makeOverview } from "@/test/fixtures";
import { OverviewView, statusText } from "./OverviewView";
import { Topology } from "./Topology";

vi.mock("@tanstack/react-router", () => ({
  Link: ({ children, ...p }: { children: React.ReactNode }) => <a {...(p as object)}>{children}</a>,
}));
afterEach(cleanup);

const done = <T,>(data: T) => ({ data, error: null, isPending: false });
const loading = { error: null, isPending: true };

// The three requests of the screen, all answered.
function cards(o = makeOverview()) {
  return {
    internet: done({ readAt: 1, stale: false, internet: o.internet, wan: o.wan }),
    nodes: done({ readAt: 1, stale: false, nodes: o.nodes }),
    clients: done({
      clients: Array.from({ length: 5 }, (_, i) =>
        makeClient({
          mac: `MAC-${i}`,
          name: `Client ${i}`,
          nodeId: i < 2 ? "n1" : "n2",
          downKBps: i === 0 ? 39 : 0,
          upKBps: i === 0 ? 11 : 0,
        }),
      ),
    }),
  };
}

describe("statusText", () => {
  it("is calm, or names the problem", () => {
    const o = makeOverview();
    expect(statusText(o.internet, o.nodes)?.text).toBe("Everything looks good.");
    expect(statusText({ ...o.internet, status: "offline" }, undefined)).toEqual({
      text: "The internet is down.",
      tone: "danger",
    });
    // Not "good" until both halves are in.
    expect(statusText(o.internet, undefined)).toBeNull();
    expect(statusText(undefined, o.nodes)).toBeNull();
    o.nodes[1]!.online = false;
    expect(statusText(undefined, o.nodes)?.text).toBe("Deco-Node-2 is offline.");
  });
});

describe("OverviewView", () => {
  it("masks the WAN IP until the eye is toggled", () => {
    render(<OverviewView {...cards()} />);
    const ip = screen.getByTestId("wan-ip");
    expect(ip.textContent).not.toContain("203.0.113.4");
    fireEvent.click(screen.getByRole("button", { name: "Show WAN IP" }));
    expect(ip.textContent).toBe("203.0.113.4");
  });

  it("shows speeds, the online client count and the badges", () => {
    render(<OverviewView {...cards()} />);
    expect(screen.getByLabelText("Live speed").textContent).toContain("39 KB/s");
    expect(screen.getByText("Online Clients (5)")).toBeTruthy();
    expect(screen.getByLabelText("3 clients")).toBeTruthy();
  });
});

describe("OverviewView loading", () => {
  it("shows the Decos while the internet and client requests are still out", () => {
    const { container } = render(
      <OverviewView internet={loading} nodes={cards().nodes} clients={loading} />,
    );
    expect(screen.getByText("Deco-Node-2")).toBeTruthy();
    expect(screen.queryByTestId("status-text")).toBeNull();
    expect(screen.queryByLabelText(/^\d+ clients$/)).toBeNull();
    // Status line, two speeds, the WAN IP and five client rows.
    expect(container.querySelectorAll('[data-slot="skeleton"]')).toHaveLength(14);
  });

  it("shows the WAN and client cards while the Decos are still out", () => {
    const { internet, clients } = cards();
    render(<OverviewView internet={internet} nodes={loading} clients={clients} />);
    expect(screen.getByTestId("wan-ip")).toBeTruthy();
    expect(screen.getByText("Client 0")).toBeTruthy();
    expect(screen.queryByTestId("topology")).toBeNull();
  });
});

describe("Topology", () => {
  it("draws client badges, the Main tag and the backhaul label", () => {
    render(<Topology nodes={makeOverview().nodes} />);
    expect(screen.getByLabelText("2 clients")).toBeTruthy();
    expect(screen.getByLabelText("3 clients")).toBeTruthy();
    expect(screen.getByText("Main")).toBeTruthy();
    expect(screen.getByText("Ethernet")).toBeTruthy();
  });
});
