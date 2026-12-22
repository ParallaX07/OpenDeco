// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

vi.mock("@tanstack/react-router", () => ({
  Link: ({ children }: { children?: React.ReactNode }) => <a href="/">{children}</a>,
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

  it("warns about a cap far below the last speed test, and needs the typed word", async () => {
    const onSet = vi.fn();
    render(
      <BandwidthView
        bandwidth={{ ...notSet, downMbps: 10, upMbps: 10 }}
        locked={false}
        measured={{ down: 90, up: 12 }}
        onSet={onSet}
      />,
    );
    fireEvent.click(screen.getByRole("switch"));
    const dialog = await screen.findByRole("dialog");
    expect(dialog.textContent).toContain("measured 90 Mbps down.");
    fireEvent.change(screen.getByLabelText(/to confirm/), { target: { value: "qos" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(onSet).toHaveBeenCalledWith({ enable: true, confirm: "qos" });
  });

  it("says that turning QoS off is not undone by itself", async () => {
    render(
      <BandwidthView
        bandwidth={{ ...notSet, enabled: true, downMbps: 10, upMbps: 10 }}
        locked={false}
        measured={NONE}
        onSet={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole("switch"));
    expect((await screen.findByRole("dialog")).textContent).toContain("QoS stays off");
  });

  it("warns only under half of a measured speed", () => {
    expect(capWarning({ downMbps: 50, upMbps: 50 }, { down: 90, up: null })).toBeNull();
    expect(capWarning({ downMbps: 40, upMbps: 1 }, NONE)).toBeNull();
  });
});
