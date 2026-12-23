// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { makeStatus } from "@/test/fixtures";
import { SessionBannerView, type SessionBannerViewProps } from "./SessionBannerView";

afterEach(cleanup);

function setup(over: Partial<SessionBannerViewProps> = {}) {
  const onAction = vi.fn();
  render(
    <SessionBannerView
      status={makeStatus()}
      failed={false}
      jobInFlight={false}
      expanded={false}
      dismissed={[]}
      onToggleExpanded={() => {}}
      onAction={onAction}
      {...over}
    />,
  );
  return { onAction };
}

const banner = () => screen.getByTestId("session-banner");
const isDisabled = (el: HTMLElement) =>
  el.hasAttribute("disabled") || el.getAttribute("aria-disabled") === "true";

describe("SessionBannerView", () => {
  it("connected: quiet, with Release for the app", () => {
    const { onAction } = setup();
    expect(banner().textContent).toContain("Connected");
    const release = screen.getByRole("button", { name: "Release for the app" });
    fireEvent.click(release);
    expect(onAction).toHaveBeenCalledWith("release", "state");
  });

  it("disables Release while a write job is in flight", () => {
    const { onAction } = setup({ jobInFlight: true });
    const release = screen.getByRole("button", { name: "Release for the app" });
    expect(isDisabled(release)).toBe(true);
    fireEvent.click(release);
    expect(onAction).not.toHaveBeenCalled();
  });

  it("released for the app: shows the pause end and Resume", () => {
    const { onAction } = setup({
      status: makeStatus({
        deco: { state: "released_for_app", retryAt: Date.UTC(2026, 11, 8, 10, 30) },
      }),
    });
    expect(banner().textContent).toContain("Released for the app");
    fireEvent.click(screen.getByRole("button", { name: "Resume" }));
    expect(onAction).toHaveBeenCalledWith("resume", "released");
  });

  it("app holds the session: backing off, no button to take over", () => {
    setup({
      status: makeStatus({ deco: { state: "app_holds_session", retryAt: Date.now() + 60_000 } }),
    });
    expect(banner().textContent).toContain("The Deco app holds the session");
    expect(screen.queryByRole("button", { name: "Release for the app" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Resume" })).toBeNull();
  });

  it("login locked: danger text and an Unlock action", () => {
    const { onAction } = setup({ status: makeStatus({ deco: { state: "login_locked" } }) });
    expect(banner().textContent).toContain("Deco login locked");
    fireEvent.click(screen.getByRole("button", { name: "Unlock" }));
    expect(onAction).toHaveBeenCalledWith("unlock-login", "login-locked");
  });

  it("host key changed: Review action", () => {
    const { onAction } = setup({
      status: makeStatus({ deco: { state: "host_key_changed", seenFingerprint: "SHA256:abc" } }),
    });
    expect(banner().textContent).toContain("Deco host key changed");
    fireEvent.click(screen.getByRole("button", { name: "Review" }));
    expect(onAction).toHaveBeenCalledWith("host-key", "host-key");
  });

  it("read-only after a firmware change shows the reason", () => {
    setup({
      status: makeStatus({ deco: { readOnly: true, readOnlyReason: "firmware changed to 1.9.0" } }),
    });
    expect(banner().textContent).toContain("Read-only: firmware changed to 1.9.0");
  });

  it("writes stopped: danger with a Clear action, ahead of everything else", () => {
    const { onAction } = setup({
      status: makeStatus({
        writesStopped: { reason: "verify failed", jobId: 4, at: 1 },
        deco: { readOnly: true, readOnlyReason: "x" },
      }),
    });
    expect(banner().textContent).toContain("Writes stopped: verify failed");
    expect(banner().textContent).toContain("+");
    fireEvent.click(screen.getByRole("button", { name: "Clear" }));
    expect(onAction).toHaveBeenCalledWith("clear-writes", "writes-stopped");
  });

  it("warns about stale jobs from the other mode until dismissed", () => {
    const status = makeStatus({ staleJobs: { count: 2, ids: [3, 4] } });
    const { onAction } = setup({ status });
    expect(banner().textContent).toContain("2 unfinished write jobs from the other mode");
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(onAction).toHaveBeenCalledWith("dismiss", "stale-jobs:3,4");
    cleanup();
    setup({ status, dismissed: ["stale-jobs:3,4"] });
    expect(banner().textContent).not.toContain("unfinished");
  });

  it.each([
    ["not_configured", "Deco not configured"],
    ["disconnected", "Not connected to the Deco"],
    ["unreachable", "Deco unreachable"],
  ] as const)("%s shows %s", (state, text) => {
    setup({ status: makeStatus({ deco: { state } }) });
    expect(banner().textContent).toContain(text);
  });

  it("a failed status request says the panel server is unreachable", () => {
    setup({ status: undefined, failed: true });
    expect(banner().textContent).toContain("Panel server unreachable");
  });

  it("keeps the same height class while loading, connected and failed", () => {
    const heights = [
      { status: undefined, failed: false },
      { status: makeStatus(), failed: false },
      { status: undefined, failed: true },
    ].map((p) => {
      setup(p);
      const cls = /\bh-12\b/.test(banner().className);
      cleanup();
      return cls;
    });
    expect(heights).toEqual([true, true, true]);
  });

  it("lists every notice in the detail overlay when expanded", async () => {
    setup({
      expanded: true,
      status: makeStatus({ deco: { readOnly: true, readOnlyReason: "firmware changed" } }),
    });
    const detail = await screen.findByTestId("session-banner-detail");
    expect(detail.textContent).toContain("Read-only: firmware changed");
    expect(detail.textContent).toContain("Connected");
  });

  it("read-only on top still offers Release for the app", () => {
    const { onAction } = setup({
      status: makeStatus({ deco: { readOnly: true, readOnlyReason: "firmware changed" } }),
    });
    expect(banner().textContent).toContain("Read-only");
    fireEvent.click(screen.getByRole("button", { name: "Release for the app" }));
    expect(onAction).toHaveBeenCalledWith("release", "state");
  });

  it("the detail overlay carries each notice's own action", async () => {
    const { onAction } = setup({
      expanded: true,
      status: makeStatus({
        writesStopped: { reason: "verify failed", jobId: 3, at: 1 },
      }),
    });
    const detail = await screen.findByTestId("session-banner-detail");
    // Banner: Clear (top notice). Overlay: Release for the connected state.
    fireEvent.click(
      Array.from(detail.querySelectorAll("button")).find(
        (b) => b.getAttribute("aria-label") === "Release for the app",
      )!,
    );
    expect(onAction).toHaveBeenCalledWith("release", "state");
  });
});
