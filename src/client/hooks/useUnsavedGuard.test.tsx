// @vitest-environment jsdom
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { useJobsStore } from "@/stores/jobs";
import { useUnsavedGuard } from "./useUnsavedGuard";

// jsdom has no scrolling, and the router scrolls on navigation.
window.scrollTo = () => {};

afterEach(() => {
  cleanup();
  useJobsStore.setState({ trackedId: null, clearedId: null });
});

let land: (v: string) => void;
function Edit() {
  const [value, setValue] = useState("a");
  const [saved, setSaved] = useState("a");
  land = setSaved;
  const unsaved = useUnsavedGuard({ value }, { value: saved }, value !== "a");
  return (
    <>
      <button onClick={() => setValue("b")}>edit</button>
      <button onClick={unsaved.markSent}>send</button>
      {unsaved.prompt}
    </>
  );
}

const open = async () => {
  const root = createRootRoute({ component: Outlet });
  const page = (path: string, component: () => React.ReactNode) =>
    createRoute({ getParentRoute: () => root, path, component });
  const router = createRouter({
    routeTree: root.addChildren([
      page("/", Edit),
      page("/other", () => <p>other screen</p>),
      page("/login", () => <p>login screen</p>),
    ]),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  render(<RouterProvider router={router as never} />);
  await screen.findByRole("button", { name: "edit" });
  return (to: string) => act(async () => void router.navigate({ to: to as "/" }));
};
const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
const asked = () => screen.queryByText("Leave without saving?");

describe("useUnsavedGuard", () => {
  it("lets a clean form leave", async () => {
    const go = await open();
    await go("/other");
    await screen.findByText("other screen");
    expect(asked()).toBeNull();
  });

  it("asks before leaving unsaved edits; Keep editing stays, Discard leaves", async () => {
    const go = await open();
    click("edit");
    await go("/other");
    await waitFor(() => expect(asked()).toBeTruthy());
    click("Keep editing");
    await waitFor(() => expect(asked()).toBeNull());
    expect(screen.queryByText("other screen")).toBeNull();
    await go("/other");
    await waitFor(() => expect(asked()).toBeTruthy());
    click("Discard changes");
    await screen.findByText("other screen");
  });

  it("does not hold back the redirect to login", async () => {
    const go = await open();
    click("edit");
    await go("/login");
    await screen.findByText("login screen");
  });

  it("stops asking once a job started for what was sent, but not if it was refused", async () => {
    const go = await open();
    click("edit");
    click("send");
    await go("/other");
    await waitFor(() => expect(asked()).toBeTruthy());
    click("Keep editing");
    act(() => useJobsStore.getState().track(7));
    await go("/other");
    await screen.findByText("other screen");
  });

  it("stops asking once the saved values land", async () => {
    const go = await open();
    click("edit");
    act(() => land("b"));
    await go("/other");
    await screen.findByText("other screen");
  });
});
