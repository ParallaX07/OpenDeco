// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { BottomTabs } from "./BottomTabs";

// jsdom has no scrolling, and the router scrolls on navigation.
window.scrollTo = () => {};

afterEach(cleanup);

async function at(path: string) {
  const root = createRootRoute({ component: BottomTabs });
  const paths = ["/", "/clients", "/more", "/more/about"];
  const routes = paths.map((p) => createRoute({ getParentRoute: () => root, path: p }));
  const router = createRouter({
    routeTree: root.addChildren(routes),
    history: createMemoryHistory({ initialEntries: [path] }),
  });
  render(<RouterProvider router={router} />);
  await screen.findByRole("navigation", { name: "Sections" });
}

const current = () => screen.getAllByRole("link", { current: "page" }).map((l) => l.textContent);

describe("BottomTabs", () => {
  it("highlights Overview on /", async () => {
    await at("/");
    expect(current()).toEqual(["Overview"]);
    expect(screen.getByRole("link", { name: "Overview" }).getAttribute("data-status")).toBe(
      "active",
    );
  });
  it("highlights Clients on /clients?mac=", async () => {
    await at("/clients?mac=MAC-1");
    expect(current()).toEqual(["Clients"]);
  });
  it("highlights More on /more/about", async () => {
    await at("/more/about");
    expect(current()).toEqual(["More"]);
  });
});
