// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { Dialog, DialogContent, DialogTitle } from "./dialog";

beforeEach(() => {
  vi.stubGlobal("matchMedia", () => ({
    matches: true,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  // jsdom lays nothing out, and an element without boxes counts as hidden.
  vi.spyOn(Element.prototype, "getClientRects").mockReturnValue([{}] as unknown as DOMRectList);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function FormThenConfirm() {
  const [step, setStep] = useState<"form" | "confirm" | null>(null);
  const close = (o: boolean) => !o && setStep(null);
  return (
    <>
      <button type="button" onClick={() => setStep("form")}>
        Add
      </button>
      <Dialog open={step === "form"} onOpenChange={close}>
        <DialogContent>
          <DialogTitle>Form</DialogTitle>
          <button type="button" onClick={() => setStep("confirm")}>
            Continue
          </button>
        </DialogContent>
      </Dialog>
      <Dialog open={step === "confirm"} onOpenChange={close}>
        <DialogContent showCloseButton={false}>
          <DialogTitle>Sure?</DialogTitle>
          <input aria-label="word" />
        </DialogContent>
      </Dialog>
    </>
  );
}

describe("Dialog on a wide screen", () => {
  it("keeps focus in the confirmation after a form, then gives it back to the button", async () => {
    render(<FormThenConfirm />);
    const add = screen.getByRole("button", { name: "Add" });
    fireEvent.click(add);
    fireEvent.click(await screen.findByRole("button", { name: "Continue" }));
    const confirm = await screen.findByRole("dialog", { name: "Sure?" });
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Form" })).toBeNull());
    await waitFor(() => expect(confirm.contains(document.activeElement)).toBe(true));
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(add));
  });
});
