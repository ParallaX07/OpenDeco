// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { queryKeys } from "@shared/query-keys";
import type { SpeedTestList, SpeedTestResult } from "@shared/schemas/diagnostics";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { SpeedTestCard } from "./SpeedTestCard";

afterEach(cleanup);

const row = (id: number, method: number, downloadMbps: number): SpeedTestResult => ({
  id,
  startedAt: 1_766_300_000_000,
  finishedAt: 1_766_300_015_000,
  status: "ok",
  message: null,
  latencyMs: 5,
  jitterMs: 1,
  downloadMbps,
  uploadMbps: 900,
  bytes: 1,
  method,
});

function show(data: SpeedTestList) {
  const qc = new QueryClient();
  qc.setQueryData(queryKeys.diagnosticsSpeedTest, data);
  render(
    <QueryClientProvider client={qc}>
      <SpeedTestCard />
    </QueryClientProvider>,
  );
}

describe("SpeedTestCard", () => {
  it("never shows an old-method number as the result, and labels it in the list", () => {
    show({
      provider: "cloudflare",
      results: [row(1, 1, 1953)],
      running: false,
      nextAllowedAt: null,
    });
    expect(screen.getByTestId("speedtest-latest").textContent).not.toContain("1953");
    expect(screen.getByTestId("speedtest-list").textContent).toContain("(old method)");
    expect(screen.getByRole("button", { name: "Run Speed Test" })).toBeTruthy();
  });

  it("says when the button works again", () => {
    show({
      provider: "cloudflare",
      results: [row(2, 2, 914)],
      running: false,
      nextAllowedAt: Date.now() + 3_600_000,
    });
    expect(screen.getByTestId("speedtest-latest").textContent).toContain("914 Mbps");
    expect(screen.getByRole("button", { name: /^Ready at/ })).toHaveProperty("disabled", true);
  });
});
