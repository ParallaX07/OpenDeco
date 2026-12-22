// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

vi.mock("@tanstack/react-router", () => ({
  Link: ({ children }: { children?: React.ReactNode }) => <a href="/">{children}</a>,
}));

vi.mock("../diagnostics/useSpeedOnu", () => ({
  notConfigured: () => false,
  useSpeedTests: () => ({ data: { results: [], running: false }, isPending: false }),
  useRunSpeedTest: () => ({ isPending: false, mutate: vi.fn() }),
}));

import { BandwidthView, capWarning } from "./QosScreen";

afterEach(cleanup);

const notSet = {
  enabled: false,
  downMbps: null,
  upMbps: null,
  maxDownMbps: 1000,
  maxUpMbps: 1000,
};
const NONE = { down: null, up: null };

describe("QoS bandwidth", () => {
  it("says Not set and won't switch on without a bandwidth", () => {
    render(<BandwidthView bandwidth={notSet} locked={false} measured={NONE} onSet={vi.fn()} />);
    expect(screen.getAllByText("Not set")).toHaveLength(2);
    expect(screen.getByRole("switch").getAttribute("aria-disabled")).toBe("true");
  });

  it("never offers to turn QoS on or off", () => {
    const on = { ...notSet, enabled: true, downMbps: 10, upMbps: 10 };
    for (const bandwidth of [notSet, on]) {
      render(
        <BandwidthView bandwidth={bandwidth} locked={false} measured={NONE} onSet={vi.fn()} />,
      );
      expect(screen.getByRole("switch").getAttribute("aria-disabled")).toBe("true");
      expect(screen.getByText(/in the Deco app/)).toBeTruthy();
      const set = screen.getByRole<HTMLButtonElement>("button", { name: "Set bandwidth" });
      expect(set.disabled).toBe(!bandwidth.enabled);
      cleanup();
    }
  });

  it("warns about rates far below the last speed test, and needs the typed word", async () => {
    const onSet = vi.fn();
    render(
      <BandwidthView
        bandwidth={{ ...notSet, enabled: true, downMbps: 10, upMbps: 10 }}
        locked={false}
        measured={{ down: 90, up: 12 }}
        onSet={onSet}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Set bandwidth" }));
    fireEvent.click(await screen.findByRole("button", { name: "Save" }));
    const word = await screen.findByLabelText(/to confirm/);
    expect(screen.getByRole("dialog").textContent).toContain("measured 90 Mbps down.");
    expect(screen.getByRole("dialog").textContent).toContain("not a hard speed limit");
    fireEvent.change(word, { target: { value: "qos" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(onSet).toHaveBeenCalledWith({ enable: true, downMbps: 10, upMbps: 10, confirm: "qos" });
  });

  it("warns only under half of a measured speed", () => {
    expect(capWarning({ downMbps: 50, upMbps: 50 }, { down: 90, up: null })).toBeNull();
    expect(capWarning({ downMbps: 40, upMbps: 1 }, NONE)).toBeNull();
  });
});
