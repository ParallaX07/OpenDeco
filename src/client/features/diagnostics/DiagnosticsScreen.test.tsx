// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { DiagnosticsResult } from "@shared/schemas/diagnostics";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { queryKeys } from "@shared/query-keys";

vi.mock("@tanstack/react-router", () => ({
  Link: ({ children }: { children?: React.ReactNode }) => <a href="/">{children}</a>,
}));

import { DiagnosticsScreen } from "./DiagnosticsScreen";

afterEach(cleanup);

const result: DiagnosticsResult = {
  startedAt: 1_766_300_000_000,
  finishedAt: 1_766_300_004_000,
  icmp: "unavailable",
  routerReadAt: null,
  routerStale: false,
  checks: [
    {
      id: "dns_deco",
      layer: "dns",
      status: "pass",
      title: "DNS through the Deco",
      evidence: "Answered",
      values: { rttMs: 12, lossPct: null },
    },
    {
      id: "ping_gw",
      layer: "isp_gateway",
      status: "unavailable",
      title: "Ping",
      evidence: "No ping binary",
      values: {},
    },
  ],
  verdict: {
    outcome: "healthy",
    layer: null,
    title: "All good",
    explanation: "Every layer answered.",
    advice: ["Nothing to do"],
    evidenceRefs: [],
  },
};

describe("DiagnosticsScreen", () => {
  it("lists a failing layer above the passing ones", () => {
    const qc = new QueryClient();
    qc.setQueryData(queryKeys.diagnostics, {
      ...result,
      checks: [
        result.checks[1]!,
        { ...result.checks[0]!, id: "v6", layer: "ipv6", status: "fail" },
      ],
    });
    render(
      <QueryClientProvider client={qc}>
        <DiagnosticsScreen />
      </QueryClientProvider>,
    );
    const rows = screen.getAllByTestId(/^check-/).map((r) => r.getAttribute("data-testid"));
    expect(rows).toEqual(["check-v6", "check-ping_gw"]);
  });

  it("shows the cached last run: verdict, layers in order, values and the ICMP note", () => {
    const qc = new QueryClient();
    qc.setQueryData(queryKeys.diagnostics, result);
    render(
      <QueryClientProvider client={qc}>
        <DiagnosticsScreen />
      </QueryClientProvider>,
    );
    expect(screen.getByTestId("diag-verdict").textContent).toContain("All good");
    const rows = screen.getAllByTestId(/^check-/).map((r) => r.getAttribute("data-testid"));
    expect(rows).toEqual(["check-ping_gw", "check-dns_deco"]);
    expect(screen.getByTestId("check-dns_deco").textContent).toContain("Latency: 12 ms");
    expect(screen.getByLabelText("Unavailable on this computer")).toBeTruthy();
    expect(screen.getByTestId("icmp-note").textContent).toContain("not available");
    expect(screen.getByRole("button", { name: "Run Diagnostics" })).toBeTruthy();
  });
});
