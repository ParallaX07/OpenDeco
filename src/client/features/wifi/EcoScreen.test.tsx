// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

const mutate = vi.hoisted(() => vi.fn());
vi.mock("@/components/PageHeader", () => ({ SubPageBar: () => null }));
vi.mock("@/hooks/useWritesOn", () => ({ useWritesOn: () => true }));
vi.mock("./useWifi", () => ({
  useJobActive: () => false,
  useSaveEco: () => ({ mutate, isPending: false }),
  useWifiSchedule: () => ({ isPending: true }),
  useEco: () => ({
    isPending: false,
    data: {
      readAt: 0,
      stale: false,
      verified: true,
      eco: {
        enabled: false,
        type: "low_power",
        scheduleMode: "all_day",
        timeBegin: 0,
        timeEnd: 60,
      },
    },
  }),
}));

import { EcoScreen } from "./EcoScreen";

afterEach(cleanup);

describe("ECO Mode switch", () => {
  it("asks for the word, and sends only after it is typed", async () => {
    render(<EcoScreen />);
    fireEvent.click(screen.getByRole("switch"));
    const word = await screen.findByLabelText(/to confirm/);
    expect(screen.getByRole("dialog").textContent).toContain("restarts for about 15-30 s");
    const apply = screen.getByRole<HTMLButtonElement>("button", { name: "Apply" });
    fireEvent.change(word, { target: { value: "ec" } });
    expect(apply.disabled).toBe(true);
    fireEvent.click(apply);
    expect(mutate).not.toHaveBeenCalled();
    fireEvent.change(word, { target: { value: "eco" } });
    fireEvent.click(apply);
    expect(mutate).toHaveBeenCalledWith({
      enabled: true,
      scheduleMode: "all_day",
      timeBegin: 0,
      timeEnd: 60,
      confirm: "eco",
    });

    // A second toggle asks for the word again.
    fireEvent.click(screen.getByRole("switch"));
    expect((await screen.findByLabelText<HTMLInputElement>(/to confirm/)).value).toBe("");
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Apply" }).disabled).toBe(true);
    expect(mutate).toHaveBeenCalledTimes(1);
  });
});
