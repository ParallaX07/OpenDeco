// @vitest-environment jsdom
import type { WriteJobState } from "@shared/schemas/jobs";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { makeJob } from "@/test/fixtures";
import { STATUS_AREA_HEIGHT, WriteStatusView } from "./WriteStatusView";

afterEach(cleanup);

const area = () => screen.getByTestId("write-status");

describe("WriteStatusView", () => {
  it.each<[WriteJobState, string]>([
    ["queued", "waiting for its turn"],
    ["snapshotting", "saving the current settings"],
    ["sending", "sending"],
    ["verifying", "verifying"],
    ["done", "done"],
    ["restored", "restored the previous value"],
  ])("renders %s", (state, text) => {
    render(<WriteStatusView job={makeJob({ state })} secondsLeft={null} />);
    expect(area().textContent).toContain(text);
    expect(area().getAttribute("data-state")).toBe(state);
  });

  it("router busy shows the live countdown", () => {
    render(<WriteStatusView job={makeJob({ state: "router_busy" })} secondsLeft={12} />);
    expect(area().textContent).toContain("router busy, retrying in 12 s");
  });

  it("failed shows the reason and can be dismissed", () => {
    const onDismiss = vi.fn();
    render(
      <WriteStatusView
        job={makeJob({ state: "failed", error: "read-back did not match" })}
        secondsLeft={null}
        onDismiss={onDismiss}
      />,
    );
    expect(area().textContent).toContain("failed, read-back did not match");
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(onDismiss).toHaveBeenCalled();
  });

  it("a finished (done) job has no dismiss button", () => {
    render(
      <WriteStatusView job={makeJob({ state: "done" })} secondsLeft={null} onDismiss={() => {}} />,
    );
    expect(screen.queryByRole("button", { name: "Dismiss" })).toBeNull();
  });

  it("keeps the same height class idle and busy", () => {
    render(<WriteStatusView job={null} secondsLeft={null} />);
    const idle = area().className;
    expect(area().textContent).toBe("");
    cleanup();
    render(<WriteStatusView job={makeJob({ state: "router_busy" })} secondsLeft={3} />);
    const busy = area().className;
    expect(idle).toContain(STATUS_AREA_HEIGHT);
    expect(busy).toContain(STATUS_AREA_HEIGHT);
  });
});
