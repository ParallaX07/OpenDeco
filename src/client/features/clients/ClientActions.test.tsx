// @vitest-environment jsdom
import type { ClientDetailView } from "@shared/schemas/clients";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { makeClient } from "@/test/fixtures";
import { ClientActionsView, type ClientActionHandlers } from "./ClientActions";
import { priorityText } from "./priorityText";

vi.mock("@tanstack/react-router", () => ({
  Link: ({ to, ...p }: { to: string }) => <a href={to} {...(p as object)} />,
}));
afterEach(cleanup);

const OK = { ok: true, reason: null };
const settings = (): ClientDetailView["settings"] => ({
  type: { value: "phone", writable: OK },
  mesh: { enabled: true, writable: OK },
  isolation: { enabled: false, writable: OK },
  link: {
    node: null,
    band: null,
    nodes: [{ id: "n1", name: "Office" }],
    bands: ["band2_4", "band5"],
    current: { node: "n1", band: "band5" },
    writable: OK,
    auto: OK,
  },
  remove: null,
});

const detail = (over: Partial<ClientDetailView> = {}): ClientDetailView => ({
  readAt: 1,
  stale: false,
  client: makeClient({ mac: "AA-BB-CC-00-00-12" }),
  blocked: false,
  reservation: null,
  priority: {
    enabled: false,
    remainTime: null,
    countMax: null,
    qosReady: false,
    writable: { ok: false, reason: "Turn QoS on and set its bandwidth first (More, QoS)." },
    off: { ok: true, reason: null },
  },
  meta: null,
  canBlock: true,
  blockRefusal: null,
  canAddReservation: true,
  canEditReservation: true,
  settings: settings(),
  ...over,
});

const handlers = (): ClientActionHandlers => ({
  rename: vi.fn(),
  block: vi.fn(),
  unblock: vi.fn(),
  reserve: vi.fn(),
  removeReservation: vi.fn(),
  saveMeta: vi.fn(),
  setType: vi.fn(),
  setMesh: vi.fn(),
  setIsolation: vi.fn(),
  setLink: vi.fn(),
  remove: vi.fn(),
  setPriority: vi.fn(),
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
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Block" }));
    expect(on.block).toHaveBeenCalledOnce();
  });

  it("disables every write and says why while the area is off", () => {
    view(detail({ reservation: { ip: "192.168.68.20" } }), handlers(), false);
    expect(btn(/^Block$/).disabled).toBe(true);
    expect(btn("Edit reserved IP").disabled).toBe(true);
    expect(btn("Remove reservation").disabled).toBe(true);
    expect(screen.getAllByTestId("writes-off-note").map((n) => n.textContent)).toEqual([
      expect.stringContaining("Changes to Clients are off."),
      expect.stringContaining("Changes to Address Reservation are off."),
    ]);
    expect(screen.getAllByTestId("writes-off-note")[0]!.textContent).toContain(
      "run its setup again",
    );
    expect(btn(/Name/).disabled).toBe(true);
  });

  it("explains the QoS prerequisite for High Priority and links to QoS", () => {
    view(detail(), handlers());
    expect(screen.getByTestId("client-actions").textContent).toContain(
      "Turn QoS on and set its bandwidth first",
    );
    expect(btn("Open QoS")).toBeTruthy();
  });

  it("offers High Priority for one hour only, and shows the time left from seconds", async () => {
    const on = detail();
    on.priority = {
      ...on.priority,
      enabled: true,
      remainTime: 3341,
      qosReady: true,
      writable: { ok: true, reason: null },
      off: { ok: true, reason: null },
    };
    view(on, handlers());
    expect(screen.getByTestId("client-actions").textContent).toContain("56 min left");
    fireEvent.click(btn(/High Priority/));
    const radio = async (name: RegExp) => screen.findByRole("radio", { name });
    expect((await radio(/^1 hour/)).getAttribute("aria-disabled")).not.toBe("true");
    for (const name of [/^Always/, /^2 hours/, /^4 hours/]) {
      expect((await radio(name)).getAttribute("aria-disabled")).toBe("true");
    }
  });

  it("shows a priority that ran out as off", () => {
    expect(priorityText({ enabled: true, remainTime: 0 })).toBe("Off");
    expect(priorityText({ enabled: true, remainTime: -1 })).toBe("Always");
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

describe("client settings", () => {
  const readOnly = { ok: false, reason: "Not verified on this Deco yet" };
  it("shows an unverified setting read-only with the server's reason", () => {
    view(
      detail({
        settings: {
          ...settings(),
          type: { value: "phone", writable: readOnly },
          mesh: { enabled: true, writable: readOnly },
          isolation: { enabled: false, writable: readOnly },
          link: { ...settings().link!, writable: readOnly, auto: readOnly },
        },
      }),
      handlers(),
    );
    expect(screen.getAllByText("Not verified on this Deco yet")).toHaveLength(4);
    expect(screen.queryByRole("button", { name: /Device type|Specified Connection/ })).toBeNull();
    for (const name of ["Mesh Technology", "Device Isolation"]) {
      expect(screen.getByRole("switch", { name }).getAttribute("aria-disabled")).toBe("true");
    }
  });

  it("asks before isolating", async () => {
    const on = handlers();
    view(detail(), on);
    fireEvent.click(screen.getByRole("switch", { name: "Device Isolation" }));
    expect(on.setIsolation).not.toHaveBeenCalled();
    fireEvent.click(await screen.findByRole("button", { name: "Isolate" }));
    expect(on.setIsolation).toHaveBeenCalledWith(true);
  });

  it.each([
    ["phone", false],
    ["other", true],
  ])("warns before isolating a %s only if it may serve others: %s", async (type, warned) => {
    const base = settings();
    view(detail({ settings: { ...base, type: { ...base.type, value: type } } }), handlers());
    fireEvent.click(screen.getByRole("switch", { name: "Device Isolation" }));
    expect((await screen.findByRole("dialog")).textContent).toContain("this panel");
    expect(screen.queryByText(/such as a NAS/) !== null).toBe(warned);
  });

  it("pins only where the device is now, both together, after the typed word", async () => {
    const on = handlers();
    view(detail(), on);
    fireEvent.click(btn(/Specified Connection/));
    expect(screen.getByRole("radio", { name: /2\.4 GHz/ }).getAttribute("aria-disabled")).toBe(
      "true",
    );
    fireEvent.click(await screen.findByRole("radio", { name: /Office/ }));
    fireEvent.click(btn("Save"));
    const word = await screen.findByLabelText(/to confirm/);
    expect(on.setLink).not.toHaveBeenCalled();
    fireEvent.change(word, { target: { value: "pin" } });
    fireEvent.click(btn("Pin"));
    expect(on.setLink).toHaveBeenCalledWith({ node: "n1", band: "band5", confirm: "pin" });
  });

  it("says a removal can't be undone and asks first", async () => {
    const on = handlers();
    view(detail({ settings: { ...settings(), remove: OK } }), on);
    fireEvent.click(btn("Remove"));
    expect((await screen.findByRole("dialog")).textContent).toContain("can't be undone");
    expect(on.remove).not.toHaveBeenCalled();
    fireEvent.click(screen.getAllByRole("button", { name: "Remove" }).at(-1)!);
    expect(on.remove).toHaveBeenCalledOnce();
  });
});

it("shows the block card while the settings are still loading", () => {
  render(
    <ClientActionsView
      client={makeClient({ mac: "AA-BB-CC-00-00-12" })}
      detail={undefined}
      access={detail()}
      meta={null}
      writesOn
      reservationsOn
      pending={false}
      on={handlers()}
    />,
  );
  expect(screen.getByRole("button", { name: "Block" })).toBeTruthy();
  expect(screen.getByRole("button", { name: /Reserve/ })).toBeTruthy();
  expect(screen.getByLabelText("Alias")).toBeTruthy();
  expect(screen.queryByText("Mesh Technology")).toBeNull();
});
