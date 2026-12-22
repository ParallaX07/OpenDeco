// @vitest-environment jsdom
import { SPEED_TEST_RECENT_MS } from "@shared/polling";
import type { SpeedTestResult } from "@shared/schemas/diagnostics";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

const speed = vi.hoisted(() => ({ results: [] as unknown[], run: vi.fn() }));

vi.mock("@tanstack/react-router", () => ({
  Link: ({ children }: { children?: React.ReactNode }) => <a href="/">{children}</a>,
}));
vi.mock("../diagnostics/useSpeedOnu", () => ({
  notConfigured: () => false,
  useSpeedTests: () => ({ data: { results: speed.results, running: false }, isPending: false }),
  useRunSpeedTest: () => ({ isPending: false, mutate: speed.run }),
}));

import { BandwidthView } from "./QosScreen";
import { recentResult, speedFill } from "./SpeedFill";

afterEach(() => {
  cleanup();
  speed.results = [];
  speed.run.mockReset();
});

const result = (patch: Partial<SpeedTestResult> = {}): SpeedTestResult => ({
  id: 1,
  startedAt: Date.now() - 20_000,
  finishedAt: Date.now() - 5_000,
  status: "ok",
  message: null,
  latencyMs: 5,
  jitterMs: 1,
  downloadMbps: 94.6,
  uploadMbps: 47,
  bytes: 1,
  method: 2,
  ...patch,
});
const max = { maxDownMbps: 1000, maxUpMbps: 1000 };

describe("speed test fill", () => {
  it("takes 90% in whole Mbps, never under the minimum", () => {
    expect(speedFill(result(), max).values).toEqual({ downMbps: 85, upMbps: 42 });
    expect(speedFill(result({ downloadMbps: 0.4 }), max).values.downMbps).toBe(1);
  });

  it("leaves a missing or implausible direction and says so", () => {
    const fill = speedFill(result({ downloadMbps: null, uploadMbps: 1953 }), max);
    expect(fill.values).toEqual({});
    expect(fill.text).toContain("Download was not measured");
    expect(fill.text).toContain("Upload is above the Deco's 1000 Mbps");
    expect(speedFill(result(), { ...max, maxUpMbps: 40 }).values).toEqual({ downMbps: 85 });
  });

  it("uses only a recent complete result", () => {
    const now = Date.now();
    const old = result({ finishedAt: now - SPEED_TEST_RECENT_MS - 1 });
    expect(recentResult([old], now)).toBeUndefined();
    expect(recentResult([result({ status: "partial" }), old], now)).toBeUndefined();
    expect(recentResult([result({ method: 1 })], now)).toBeUndefined();
    expect(recentResult([result({ status: "failed" }), result({ id: 2 })], now)?.id).toBe(2);
  });

  const open = async (onSet = vi.fn()) => {
    render(
      <BandwidthView
        bandwidth={{ enabled: false, downMbps: 10, upMbps: 10, ...max }}
        locked={false}
        measured={{ down: null, up: null }}
        onSet={onSet}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Set bandwidth" }));
    await screen.findByRole("button", { name: "Use speed test" });
    const value = (label: RegExp) => (screen.getByLabelText(label) as HTMLInputElement).value;
    return {
      onSet,
      down: () => value(/Download bandwidth \(/),
      up: () => value(/Upload bandwidth \(/),
    };
  };

  it("fills the fields from a recent result without testing or saving", async () => {
    speed.results = [result()];
    const form = await open();
    fireEvent.click(screen.getByRole("button", { name: "Use speed test" }));
    expect([form.down(), form.up()]).toEqual(["85", "42"]);
    expect(screen.getByText(/Measured 95 Mbps down, 47 Mbps up/)).toBeTruthy();
    expect(speed.run).not.toHaveBeenCalled();
    expect(form.onSet).not.toHaveBeenCalled();
  });

  it("runs a test when there is no recent one, and keeps what it could not measure", async () => {
    speed.run.mockImplementation((_: unknown, o: { onSuccess: (r: SpeedTestResult) => void }) =>
      o.onSuccess(result({ status: "partial", uploadMbps: null, message: "A request failed" })),
    );
    const form = await open();
    expect(screen.getByText(/up to 2 GB/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Use speed test" }));
    expect(speed.run).toHaveBeenCalledTimes(1);
    expect([form.down(), form.up()]).toEqual(["85", "10"]);
    expect(screen.getByText(/Upload was not measured.*A request failed/)).toBeTruthy();
  });
});
