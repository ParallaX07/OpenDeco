// @vitest-environment jsdom
import type { ClientDetailView } from "@shared/schemas/clients";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { makeClient } from "@/test/fixtures";
import { ClientActionsView, type ClientActionHandlers } from "./ClientActions";

afterEach(cleanup);

const detail = (over: Partial<ClientDetailView> = {}): ClientDetailView => ({
  readAt: 1,
  stale: false,
  client: makeClient({ mac: "AA-BB-CC-00-00-12" }),
  blocked: false,
  reservation: null,
  priority: { enabled: false, remainTime: null, countMax: null, qosReady: false },
  meta: null,
  canBlock: true,
  blockRefusal: null,
  canAddReservation: true,
  canEditReservation: true,
  ...over,
});

const handlers = (): ClientActionHandlers => ({
  rename: vi.fn(),
  block: vi.fn(),
  unblock: vi.fn(),
  reserve: vi.fn(),
  removeReservation: vi.fn(),
  saveMeta: vi.fn(),
});

const view = (
  d: ClientDetailView,
  on: ClientActionHandlers,
  writesOn = true,
  reservationsOn = writesOn,
) =>
  render(
    <ClientActionsView
      client={d.client}
      detail={d}
      writesOn={writesOn}
      reservationsOn={reservationsOn}
      pending={false}
      on={on}
    />,
  );
const btn = (name: RegExp | string) => screen.getByRole("button", { name }) as HTMLButtonElement;

describe("ClientActionsView", () => {
  it("disables Block with the server's reason for this device", () => {
    const on = handlers();
    view(
      detail({
        canBlock: false,
        blockRefusal: { reason: "self", message: "This is the device you're using." },
      }),
      on,
    );
    expect(btn(/^Block$/).disabled).toBe(true);
    expect(screen.getByTestId("block-reason").textContent).toBe("This is the device you're using.");
    fireEvent.click(btn(/^Block$/));
    expect(on.block).not.toHaveBeenCalled();
  });

  it("asks before blocking", async () => {
    const on = handlers();
    view(detail(), on);
    fireEvent.click(btn(/^Block$/));
    expect(on.block).not.toHaveBeenCalled();
    fireEvent.click(
      await screen
        .findByRole("button", { name: "Block", description: undefined })
        .then(() => screen.getAllByRole("button", { name: "Block" }).at(-1)!),
    );
    expect(on.block).toHaveBeenCalledOnce();
  });

  it("disables every write and says why while the area is off", () => {
    view(detail({ reservation: { ip: "192.168.68.20" } }), handlers(), false);
    expect(btn(/^Block$/).disabled).toBe(true);
    expect(btn("Edit reserved IP").disabled).toBe(true);
    expect(btn("Remove reservation").disabled).toBe(true);
    expect(screen.getAllByTestId("writes-off-note").map((n) => n.textContent)).toEqual([
      expect.stringContaining("Writes for Clients are off."),
      expect.stringContaining("Writes for Address Reservation are off."),
    ]);
    expect(screen.getAllByTestId("writes-off-note")[0]!.textContent).toContain("DECO_WRITES");
    expect(btn(/Name/).disabled).toBe(true);
  });

  it("explains the QoS prerequisite for High Priority, read only", () => {
    view(detail(), handlers());
    expect(screen.getByTestId("client-actions").textContent).toContain(
      "needs QoS bandwidth to be set first",
    );
  });

  it("rejects a bad IP in the reservation form without calling the server", async () => {
    const on = handlers();
    view(detail(), on);
    fireEvent.click(btn(/Reserve/));
    const ip = await screen.findByLabelText("Reserved IP address");
    fireEvent.change(ip, { target: { value: "300.1.1.1" } });
    fireEvent.click(btn("Reserve"));
    await new Promise((r) => setTimeout(r, 50));
    expect(on.reserve).not.toHaveBeenCalled();
    fireEvent.change(ip, { target: { value: "192.168.68.50" } });
    fireEvent.click(btn("Reserve"));
    await waitFor(() => expect(on.reserve).toHaveBeenCalled());
    expect(vi.mocked(on.reserve).mock.calls[0]![1]).toBe("192.168.68.50");
  });

  it("saves local notes with tags split", async () => {
    const on = handlers();
    view(detail(), on);
    fireEvent.change(screen.getByLabelText("Alias"), { target: { value: "Kitchen" } });
    fireEvent.change(screen.getByLabelText(/Tags/), { target: { value: "a, b,, c" } });
    fireEvent.click(btn("Save in this panel"));
    await waitFor(() => expect(on.saveMeta).toHaveBeenCalled());
    expect(vi.mocked(on.saveMeta).mock.calls[0]![0]).toEqual({
      alias: "Kitchen",
      notes: null,
      tags: ["a", "b", "c"],
      protected: false,
    });
  });

  it("saves the protected flag with the notes", async () => {
    const on = handlers();
    view(detail(), on);
    fireEvent.click(screen.getByRole("switch", { name: /Protected/ }));
    fireEvent.click(btn("Save in this panel"));
    await waitFor(() => expect(on.saveMeta).toHaveBeenCalled());
    expect(vi.mocked(on.saveMeta).mock.calls[0]![0]).toMatchObject({ protected: true });
  });
});

describe("reservation controls", () => {
  it("Reserve follows canAddReservation and the reservations area, not canEditReservation", () => {
    // An unreserved client has nothing to edit, yet can be given a reservation.
    view(detail({ canEditReservation: false, canAddReservation: true }), handlers());
    expect(btn(/Reserve/).disabled).toBe(false);
    cleanup();
    view(detail({ canAddReservation: false }), handlers());
    expect(btn(/Reserve/).disabled).toBe(true);
    cleanup();
    // Clients area on, reservations off: only the reservation row is locked.
    view(detail(), handlers(), true, false);
    expect(btn(/Reserve/).disabled).toBe(true);
    expect(btn(/^Block$/).disabled).toBe(false);
  });
});
