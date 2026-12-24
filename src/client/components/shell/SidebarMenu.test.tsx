// @vitest-environment jsdom
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { SidebarMenu } from "./SidebarMenu";

// jsdom has no scrolling, and the router scrolls on navigation.
window.scrollTo = () => {};

afterEach(cleanup);

function show(path: string, onClick = () => {}) {
  const root = createRootRoute({
    component: () => (
      <div onClick={onClick}>
        <SidebarMenu />
      </div>
    ),
  });
  const item = createRoute({ getParentRoute: () => root, path: "/more/$item" });
  const router = createRouter({
    routeTree: root.addChildren([item]),
    history: createMemoryHistory({ initialEntries: [path] }),
  });
  render(<RouterProvider router={router as never} />);
}

const link = (name: string) => screen.queryByRole("link", { name: new RegExp(`^${name}`) });

describe("sidebar menu", () => {
  it("folds parents until their chevron, without telling the rail to close", async () => {
    const onClick = vi.fn();
    show("/more/about", onClick);
    const chevron = await screen.findByRole("button", { name: "Advanced pages" });
    expect(chevron.getAttribute("aria-expanded")).toBe("false");
    expect(link("WAN Port")).toBeNull();
    expect(link("Managers")).toBeNull();
    fireEvent.click(chevron);
    expect(chevron.getAttribute("aria-expanded")).toBe("true");
    expect(link("WAN Port")).not.toBeNull();
    expect(onClick).not.toHaveBeenCalled();
  });

  it("opens the parents of the current page and highlights it", async () => {
    show("/more/upnp");
    await screen.findByRole("button", { name: "Advanced pages" });
    expect(link("UPNP")?.getAttribute("aria-current")).toBe("page");
  });
});
