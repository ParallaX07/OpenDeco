// @vitest-environment jsdom
import type { DhcpView } from "@shared/schemas/dhcp";
import type { LanIpView } from "@shared/schemas/lanIp";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { MASKED_MAC } from "@/features/clients/clientUi";
import { KeepList, LeaseList } from "./DhcpServerScreen";
import { LanIpWarning } from "./LanIpScreen";

vi.mock("@tanstack/react-router", () => ({
  Link: ({ children, search }: { children?: React.ReactNode; search?: { mac: string } }) => (
    <a href={`/clients?mac=${search?.mac}`}>{children}</a>
  ),
}));
afterEach(cleanup);

const keep: NonNullable<DhcpView["keep"]> = [
  { ip: "192.168.68.101", why: "Address Reservation", side: "inside" },
  { ip: "192.168.68.250", why: "Deco unit", side: "inside" },
  { ip: "192.168.68.50", why: "this computer", side: "outside" },
];

describe("KeepList", () => {
  it("marks exactly the addresses the typed range would leave out", () => {
    render(<KeepList keep={keep} start="192.168.68.100" end="192.168.68.240" />);
    expect(screen.getAllByTestId("left-out")).toHaveLength(1);
    expect(screen.getAllByTestId("kept")).toHaveLength(2);
    cleanup();
    render(<KeepList keep={keep} start="192.168.68.100" end="192.168.68.250" />);
    expect(screen.queryByTestId("left-out")).toBeNull();
    cleanup();
    // a pool growing over the static computer at .50 covers it
    render(<KeepList keep={keep} start="192.168.68.40" end="192.168.68.250" />);
    expect(screen.getByText("Covered")).toBeTruthy();
    expect(screen.getByText(/this computer: must stay outside the pool/)).toBeTruthy();
  });
});

describe("LeaseList", () => {
  const leases = [
    {
      mac: "AA-BB-CC-00-00-01",
      ip: "192.168.68.100",
      name: "Laptop",
      clientMac: "AA-BB-CC-00-00-01",
      reservedIp: "192.168.68.101",
    },
  ];
  it("masks MACs until asked and says there is no expiry", () => {
    render(<LeaseList leases={leases} reservationsRead />);
    expect(screen.getByRole("link").getAttribute("href")).toBe("/clients?mac=AA-BB-CC-00-00-01");
    expect(screen.getByText("Reserved")).toBeTruthy();
    expect(screen.getByText("Reserved address 192.168.68.101")).toBeTruthy();
    expect(screen.getByText(MASKED_MAC)).toBeTruthy();
    expect(screen.queryByText("AA-BB-CC-00-00-01")).toBeNull();
    expect(screen.getByText(/does not report when a lease expires/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Show MACs" }));
    expect(screen.getByText("AA-BB-CC-00-00-01")).toBeTruthy();
  });
});

describe("LanIpWarning", () => {
  const view = {
    hostIps: ["192.168.68.50"],
    reservedIps: ["192.168.68.101"],
    portForwardCount: 2,
    routeCount: 0,
    pool: { start: "192.168.68.100", end: "192.168.68.250" },
  } as LanIpView;
  it("says every device moves and that the migration of pool and reservations is unknown", () => {
    render(<LanIpWarning view={view} />);
    const text = screen.getByTestId("lan-ip-warning").textContent ?? "";
    expect(text).toMatch(/Every device gets a new address/);
    expect(text).toMatch(/192\.168\.68\.50/);
    expect(text).toMatch(/second address in the new network/);
    expect(text).toMatch(/not known whether the Deco moves/);
    expect(text).toMatch(/1 Address Reservation/);
    expect(text).toMatch(/2 port forwarding rule/);
  });
});
