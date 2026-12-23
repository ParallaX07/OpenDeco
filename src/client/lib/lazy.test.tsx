// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { lazyDialog } from "./lazy";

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
