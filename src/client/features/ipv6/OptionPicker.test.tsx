// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import "@/lib/clicked";
import { OptionPicker } from "./OptionPicker";
import { ChoiceRow } from "./rows";

const OPTIONS = [
  { value: "a", label: "Auto" },
  { value: "m", label: "Manual" },
  { value: "x", label: "Other", disabled: true, hint: "Not supported yet" },
];

function Harness({ onSelect }: { onSelect: (v: string) => void }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <ChoiceRow label="DNS Address" value="Auto" onClick={() => setOpen(true)} />
      <OptionPicker
        open={open}
        onOpenChange={setOpen}
        title="DNS Address"
        options={OPTIONS}
        value="a"
        onSelect={onSelect}
      />
    </>
  );
}

const width = (wide: boolean) =>
  vi.stubGlobal("matchMedia", () => ({
    matches: wide,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("OptionPicker", () => {
  it("drops down on a wide screen: picking closes it and focus returns to the row", async () => {
    width(true);
    // The menu is a lazy chunk, and the picker only remembers the clicked row for
    // 1.5 s (clicked.ts). Load the chunk first so a cold transform on a busy
    // machine cannot eat that window.
    await import("./OptionMenu");
    // jsdom lays nothing out, and an element without boxes counts as hidden.
    vi.spyOn(Element.prototype, "getClientRects").mockReturnValue([{}] as unknown as DOMRectList);
    const onSelect = vi.fn();
    render(<Harness onSelect={onSelect} />);
    const row = screen.getByRole("button", { name: /DNS Address/ });
    fireEvent.click(row);
    const items = await screen.findAllByRole("menuitemradio");
    expect(items.map((i) => i.getAttribute("aria-checked"))).toEqual(["true", "false", "false"]);
    expect(screen.queryByRole("dialog")).toBeNull();
    // Focus moves into the menu a moment after it opens (later when the machine is
    // busy); it can only go back to the row if the menu had it when it closed.
    const menu = screen.getByRole("menu");
    await waitFor(() => expect(menu.contains(document.activeElement)).toBe(true));
    fireEvent.click(items[2]!);
    expect(onSelect).not.toHaveBeenCalled();
    fireEvent.click(items[1]!);
    expect(onSelect).toHaveBeenCalledExactlyOnceWith("m");
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(row));
  });

  it("opens a sheet on a phone", async () => {
    width(false);
    render(<Harness onSelect={() => {}} />);
    fireEvent.click(screen.getByRole("button", { name: /DNS Address/ }));
    expect(await screen.findByRole("dialog")).toBeTruthy();
    expect(screen.queryByRole("menu")).toBeNull();
  });
});
