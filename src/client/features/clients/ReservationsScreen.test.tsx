// @vitest-environment jsdom
import type { ReservationView } from "@shared/schemas/clients";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { ReservationList } from "./ReservationsScreen";
import { BlockedList } from "./BlockedScreen";

afterEach(cleanup);

const view: ReservationView = {
  readAt: 1,
  stale: false,
  maxCount: 32,
  lan: { ip: "192.168.68.1", mask: "255.255.255.0" },
  reservations: [
    {
      mac: "AA-BB-CC-00-00-01",
      ip: "192.168.68.20",
      name: "Printer",
      online: true,
      editable: true,
    },
    { mac: "AA-BB-CC-00-00-02", ip: "192.168.68.21", name: "Me", online: true, editable: false },
  ],
};

describe("ReservationList", () => {
  it("masks MACs, locks non-editable rows, and removes an editable one", () => {
    const onRemove = vi.fn();
    render(
      <ReservationList
        view={view}
        writesOn
        pending={false}
        onAdd={() => {}}
        onEdit={() => {}}
        onRemove={onRemove}
      />,
    );
    expect(document.body.textContent).not.toContain("AA-BB-CC");
    fireEvent.click(screen.getByRole("button", { name: "Show MACs" }));
    expect(document.body.textContent).toContain("AA-BB-CC-00-00-01");
    expect((screen.getByRole("button", { name: "Remove Me" }) as HTMLButtonElement).disabled).toBe(
      true,
    );
    fireEvent.click(screen.getByRole("button", { name: "Remove Printer" }));
    expect(onRemove).toHaveBeenCalledWith(view.reservations[0]);
  });

  it("is read-only with a note while writes are off", () => {
    render(
      <ReservationList
        view={view}
        writesOn={false}
        pending={false}
        onAdd={() => {}}
        onEdit={() => {}}
        onRemove={() => {}}
      />,
    );
    expect((screen.getByRole("button", { name: /Add/ }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByTestId("writes-off-note").textContent).toContain(
      "Changes to Address Reservation are off.",
    );
  });
});

describe("BlockedList", () => {
  it("unblocks an entry", () => {
    const onUnblock = vi.fn();
    render(
      <BlockedList
        view={{
          readAt: 1,
          stale: false,
          maxCount: 32,
          clients: [{ mac: "AA-BB-CC-00-00-09", name: "Cam", type: "camera", meta: null }],
        }}
        writesOn
        pending={false}
        onUnblock={onUnblock}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Unblock Cam" }));
    expect(onUnblock).toHaveBeenCalledWith("AA-BB-CC-00-00-09");
  });
});
