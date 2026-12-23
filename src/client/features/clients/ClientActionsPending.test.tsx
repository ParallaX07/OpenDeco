// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { makeClient } from "@/test/fixtures";
import { ClientActions } from "./ClientActions";

const m = vi.hoisted(() => ({ view: vi.fn(), busy: "" }));
vi.mock("@tanstack/react-router", () => ({ Link: (p: object) => <a {...p} /> }));
vi.mock("@/hooks/useWritesOn", () => ({ useWritesOn: () => true }));
vi.mock("./useClientActions", () => {
  const hook = (name: string) => () => ({ isPending: m.busy === name, mutate: vi.fn() });
  return {
    useClientDetail: () => ({
      isPending: false,
      data: {
        blocked: false,
        canBlock: true,
        blockRefusal: null,
        reservation: null,
        canAddReservation: true,
        canEditReservation: true,
        meta: null,
        settings: {
          type: { value: "phone", writable: { ok: true, reason: null } },
          mesh: null,
          isolation: null,
          link: null,
          remove: null,
        },
        priority: {
          enabled: false,
          remainTime: null,
          countMax: null,
          qosReady: true,
          writable: { ok: true, reason: null },
          off: { ok: true, reason: null },
        },
      },
    }),
    useClientAccess: () => ({ isPending: true }),
    useClientMeta: () => ({ isPending: true }),
    useRename: hook("rename"),
    useBlock: hook("block"),
    useUnblock: hook("unblock"),
    useAddReservation: hook("add"),
    useEditReservation: hook("edit"),
    useRemoveReservation: hook("remove"),
    useSaveMeta: hook("meta"),
    useSetType: hook("type"),
    useSetMesh: hook("mesh"),
    useSetIsolation: hook("isolation"),
    useSetLink: hook("link"),
    useSetPriority: hook("priority"),
    useRemoveClient: hook("drop"),
  };
});
afterEach(cleanup);

it.each([
  ["", false],
  ["priority", true],
])("holds the other actions while %s is being sent", (busy, disabled) => {
  m.busy = busy;
  render(<ClientActions client={makeClient({ mac: "AA-BB-CC-00-00-12" })} />);
  const block = screen.getByRole("button", { name: "Block" }) as HTMLButtonElement;
  expect(block.disabled).toBe(disabled);
});
