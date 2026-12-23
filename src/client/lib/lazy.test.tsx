// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { lazyDialog, preloadWaiting } from "./lazy";

afterEach(cleanup);

describe("lazyDialog", () => {
  it("renders nothing until first opened, then stays mounted so it can close", async () => {
    const Dialog = lazyDialog<{ open: boolean }>(() =>
      Promise.resolve((p: { open: boolean }) => <p>{p.open ? "open" : "closed"}</p>),
    );
    const view = render(<Dialog open={false} />);
    expect(view.container.textContent).toBe("");
    view.rerender(<Dialog open />);
    expect(await screen.findByText("open")).toBeTruthy();
    view.rerender(<Dialog open={false} />);
    expect(screen.getByText("closed")).toBeTruthy();
  });
});

describe("preloadWaiting", () => {
  it("fetches a waiting chunk, which then opens without suspending", async () => {
    let fetched = false;
    const Dialog = lazyDialog<{ open: boolean }>(async () => {
      fetched = true;
      return () => <p>ready</p>;
    });
    preloadWaiting();
    await vi.waitFor(() => expect(fetched).toBe(true));
    render(<Dialog open />);
    expect(screen.getByText("ready")).toBeTruthy();
  });
});
