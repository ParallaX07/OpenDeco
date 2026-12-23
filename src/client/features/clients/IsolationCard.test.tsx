// @vitest-environment jsdom
import { STALE_LABEL_GRACE_MS } from "@shared/cadence";
import type { ClientIsolationView } from "@shared/schemas/clients";
import { queryKeys } from "@shared/query-keys";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { ClearAllView, IsolationCard, IsolationView } from "./IsolationCard";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const OK = { ok: true, reason: null };
const view: ClientIsolationView = {
  readAt: 1,
  stale: false,
  enabled: false,
  devices: [{ mac: "AA-BB-CC-00-00-10", name: "Printer", online: true }],
  writable: OK,
  off: OK,
  clearAll: { count: 2, writable: OK },
};

describe("Device Isolation card", () => {
  it("says what isolating does and asks before turning it on", async () => {
    const onSet = vi.fn();
    render(
      <IsolationView
        view={{ ...view, devices: [] }}
        writesOn
        pending={false}
        onSet={onSet}
        onRemove={vi.fn()}
      />,
    );
    expect(screen.getByText(/No device is on the list/)).toBeTruthy();
    fireEvent.click(screen.getByRole("switch", { name: "Device Isolation" }));
    expect((await screen.findByRole("dialog")).textContent).toContain("this panel");
    expect(onSet).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Turn on" }));
    expect(onSet).toHaveBeenCalledWith(true);
  });

  it("removes a listed device only while the switch is on", () => {
    const onRemove = vi.fn();
    const props = { writesOn: true, pending: false, onSet: vi.fn(), onRemove };
    const { rerender } = render(<IsolationView view={{ ...view, enabled: true }} {...props} />);
    fireEvent.click(screen.getByRole("button", { name: "Remove Printer" }));
    expect(onRemove).toHaveBeenCalledWith("AA-BB-CC-00-00-10");
    rerender(<IsolationView view={view} {...props} />);
    const button = screen.getByRole("button", { name: "Remove Printer" });
    expect((button as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText(/clear the list in the Deco app/)).toBeTruthy();
  });

  it("warns that listed devices stay behind before turning it off", async () => {
    const onSet = vi.fn();
    render(
      <IsolationView
        view={{ ...view, enabled: true }}
        writesOn
        pending={false}
        onSet={onSet}
        onRemove={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole("switch", { name: "Device Isolation" }));
    expect((await screen.findByRole("dialog")).textContent).toContain("remove them first");
    fireEvent.click(screen.getByRole("button", { name: "Turn off" }));
    expect(onSet).toHaveBeenCalledWith(false);
  });

  it("is disabled with the reason", () => {
    const writable = { ok: false, reason: "Not verified on this Deco yet" };
    render(
      <IsolationView
        view={{ ...view, writable }}
        writesOn
        pending={false}
        onSet={vi.fn()}
        onRemove={vi.fn()}
      />,
    );
    expect(screen.getByText(/Not verified on this Deco yet/)).toBeTruthy();
    expect(screen.getByRole("switch").getAttribute("aria-disabled")).toBe("true");
  });
});

describe("Clear All", () => {
  it("needs the typed word", async () => {
    const onClear = vi.fn();
    render(<ClearAllView clearAll={view.clearAll} writesOn pending={false} onClear={onClear} />);
    fireEvent.click(screen.getByRole("button", { name: "Clear All" }));
    const word = await screen.findByLabelText(/to confirm/);
    const confirm = () =>
      screen.getAllByRole("button", { name: "Clear All", hidden: true }).at(-1)!;
    expect((confirm() as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(word, { target: { value: "clear" } });
    fireEvent.click(confirm());
    expect(onClear).toHaveBeenCalledWith("clear");
  });
});

it("marks what it shows as old when the refetch fails", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("fetch", () => Promise.reject(new TypeError("offline")));
  const client = new QueryClient();
  client.setQueryData(queryKeys.clientIsolation, view);
  render(
    <QueryClientProvider client={client}>
      <IsolationCard />
    </QueryClientProvider>,
  );
  await act(() => vi.advanceTimersByTimeAsync(STALE_LABEL_GRACE_MS + 100));
  expect(screen.getByText(/last known data/)).toBeTruthy();
  expect(screen.getByText("Printer")).toBeTruthy();
  vi.useRealTimers();
});
