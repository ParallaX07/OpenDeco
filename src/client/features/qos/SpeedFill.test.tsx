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
const max = {
  enabled: false,
  downMbps: null,
  upMbps: null,
  maxDownMbps: 1000,
  maxUpMbps: 1000,
};
const limited = { ...max, enabled: true, downMbps: 150, upMbps: 40 };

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
    expect(recentResult([old], now, max)).toBeUndefined();
    expect(recentResult([result({ status: "partial" }), old], now, max)).toBeUndefined();
    expect(recentResult([result({ method: 1 })], now, max)).toBeUndefined();
    expect(recentResult([result({ status: "failed" }), result({ id: 2 })], now, max)?.id).toBe(2);
  });

  it("does not fill what may only be the QoS limit while QoS is on", () => {
    // 145 of a 150 limit is the limit; 47 is above 110% of 40, so it is the line.
    const fill = speedFill(result({ downloadMbps: 145 }), limited);
    expect(fill.values).toEqual({ upMbps: 42 });
    expect(fill.text).toContain("Download may be held down by QoS");
    expect(speedFill(result({ downloadMbps: 165 }), limited).values.downMbps).toBeUndefined();
    expect(speedFill(result({ downloadMbps: 170 }), limited).values.downMbps).toBe(153);
    // With QoS off the stored limit caps nothing.
    const off = { ...limited, enabled: false };
    expect(speedFill(result({ downloadMbps: 145 }), off).values.downMbps).toBe(130);
  });

  it("does not reuse, with QoS off, a result that looks taken while it was on", () => {
    const now = Date.now();
    const off = { ...limited, enabled: false };
    expect(recentResult([result({ downloadMbps: 145 })], now, off)).toBeUndefined();
    expect(recentResult([result({ downloadMbps: 300 })], now, off)).toBeDefined();
    expect(recentResult([result({ downloadMbps: 145 })], now, limited)).toBeDefined();
  });

  const open = async (
    qos = { ...max, enabled: true, downMbps: 10, upMbps: 10 },
    onSet = vi.fn(),
  ) => {
    render(
      <BandwidthView
        bandwidth={qos}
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

  it("saves what it filled after the typed word", async () => {
    speed.results = [result()];
    const form = await open();
    fireEvent.click(screen.getByRole("button", { name: "Use speed test" }));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    fireEvent.change(await screen.findByLabelText(/to confirm/), { target: { value: "qos" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(form.onSet).toHaveBeenCalledWith({
      enable: true,
      downMbps: 85,
      upMbps: 42,
      confirm: "qos",
    });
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
