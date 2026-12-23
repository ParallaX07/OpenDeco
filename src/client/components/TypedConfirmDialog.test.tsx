// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { CLEAR_WRITES_CONFIRM } from "@shared/schemas/status";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { TypedConfirmDialogContent as TypedConfirmDialog } from "./TypedConfirmDialogContent";

afterEach(cleanup);

function setup(expected: string) {
  const onConfirm = vi.fn();
  render(
    <TypedConfirmDialog
      open
      onOpenChange={() => {}}
      title="Confirm"
      description="Are you sure?"
      expected={expected}
      confirmLabel="Do it"
      onConfirm={onConfirm}
    />,
  );
  const button = screen.getByRole("button", { name: "Do it" });
  const input = screen.getByRole("textbox");
  const disabled = () =>
    button.hasAttribute("disabled") || button.getAttribute("aria-disabled") === "true";
  return { onConfirm, button, input, disabled };
}

describe("TypedConfirmDialog", () => {
  it("gates the clear-writes word: wrong text keeps the button disabled", () => {
    const { input, disabled, button, onConfirm } = setup(CLEAR_WRITES_CONFIRM);
    expect(disabled()).toBe(true);
    fireEvent.change(input, { target: { value: "Clear" } });
    expect(disabled()).toBe(true);
    fireEvent.change(input, { target: { value: CLEAR_WRITES_CONFIRM } });
    expect(disabled()).toBe(false);
    fireEvent.click(button);
    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(onConfirm).toHaveBeenCalledWith(CLEAR_WRITES_CONFIRM);
  });

  it("starts empty again after the parent closes it itself and reopens it", () => {
    const dialog = (open: boolean) => (
      <TypedConfirmDialog
        open={open}
        onOpenChange={() => {}}
        title="Confirm"
        description="Are you sure?"
        expected="eco"
        confirmLabel="Do it"
        onConfirm={() => {}}
      />
    );
    const { rerender } = render(dialog(true));
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "eco" } });
    fireEvent.click(screen.getByRole("button", { name: "Do it" }));
    rerender(dialog(false));
    rerender(dialog(true));
    expect(screen.getByRole<HTMLInputElement>("textbox").value).toBe("");
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Do it" }).disabled).toBe(true);
  });

  it("host key: the seen fingerprint must be typed exactly", () => {
    const fp = "SHA256:AbCd+/12=";
    const { input, disabled } = setup(fp);
    fireEvent.change(input, { target: { value: "SHA256:abcd+/12=" } });
    expect(disabled()).toBe(true);
    fireEvent.change(input, { target: { value: `${fp} ` } });
    expect(disabled()).toBe(true);
    fireEvent.change(input, { target: { value: fp } });
    expect(disabled()).toBe(false);
  });
});
