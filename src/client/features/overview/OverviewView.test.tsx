// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { makeOverview } from "@/test/fixtures";
import { OverviewView, statusText } from "./OverviewView";
import { Topology } from "./Topology";

vi.mock("@tanstack/react-router", () => ({
  Link: ({ children, ...p }: { children: React.ReactNode }) => <a {...(p as object)}>{children}</a>,
}));
afterEach(cleanup);

describe("statusText", () => {
  it("is calm, or names the problem", () => {
    expect(statusText(makeOverview()).text).toBe("Everything looks good.");
    expect(
      statusText(
        makeOverview({ internet: { status: "offline", cablePlugged: true, connectType: null } }),
      ),
    ).toEqual({
      text: "The internet is down.",
      tone: "danger",
    });
    const o = makeOverview();
    o.nodes[1]!.online = false;
    expect(statusText(o).text).toBe("Deco-Node-2 is offline.");
  });
});

describe("OverviewView", () => {
  it("masks the WAN IP until the eye is toggled", () => {
    render(<OverviewView overview={makeOverview()} clients={[]} />);
    const ip = screen.getByTestId("wan-ip");
    expect(ip.textContent).not.toContain("203.0.113.4");
    fireEvent.click(screen.getByRole("button", { name: "Show WAN IP" }));
    expect(ip.textContent).toBe("203.0.113.4");
  });

  it("shows speeds and the online client count", () => {
    render(<OverviewView overview={makeOverview()} clients={[]} />);
    expect(screen.getByLabelText("Live speed").textContent).toContain("39 KB/s");
    expect(screen.getByText("Online Clients (5)")).toBeTruthy();
  });
});

describe("OverviewView loading", () => {
  it("reserves skeleton rows for the online clients while they load", () => {
    const { container } = render(
      <OverviewView overview={makeOverview()} clients={[]} clientsLoading />,
    );
    expect(container.querySelectorAll('[role="region"] [data-slot="skeleton"]')).toHaveLength(10);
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
