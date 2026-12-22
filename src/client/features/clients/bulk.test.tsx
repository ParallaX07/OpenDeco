// @vitest-environment jsdom
import type { BulkBatch, BulkItem } from "@shared/schemas/bulk";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { makeClient } from "@/test/fixtures";
import { RenameRows, ReserveRows } from "./BulkBar";
import { bulkToast } from "./useBulk";

afterEach(cleanup);

const item = (label: string, status: BulkItem["status"], message: string | null = null) => ({
  mac: label,
  label,
  status,
  jobId: null,
  message,
});
const batch = (state: BulkBatch["state"], items: BulkItem[]): BulkBatch => ({
  startedAt: 1,
  action: "block",
  state,
  stopping: false,
  stopReason: state === "finished" ? "B failed." : null,
  items,
});

describe("bulkToast", () => {
  it("shows progress and how long is left while running", () => {
    const t = bulkToast(batch("running", [item("A", "done"), item("B", "sending")]));
    expect(t).toMatchObject({ kind: "loading", title: "Blocking: 1 of 2 done" });
    expect(t.lines).toContain("Now: B");
    expect(t.lines.join(" ")).toMatch(/Time left: about 25 s to 2 min/);
  });

  it("says exactly which clients were done, failed and not tried", () => {
    const t = bulkToast(
      batch("finished", [
        item("A", "done"),
        item("B", "failed", "Not sent: no"),
        item("C", "not_tried"),
      ]),
    );
    expect(t.kind).toBe("error");
    expect(t.lines).toEqual(["B failed.", "Done: A", "Failed: B (Not sent: no)", "Not tried: C"]);
  });

  it("is a success only when every client was done", () => {
    expect(bulkToast(batch("finished", [item("A", "done")])).kind).toBe("success");
  });
});

describe("bulk forms", () => {
  const two = [
    makeClient({ mac: "A", name: "Lamp", ip: "192.168.68.9" }),
    makeClient({ mac: "B", name: "Plug", ip: "192.168.68.10" }),
  ];

  it("sends only the names that changed", async () => {
    const onSubmit = vi.fn();
    render(<RenameRows clients={two} onSubmit={onSubmit} />);
    fireEvent.change(screen.getByLabelText("Plug"), { target: { value: " Heater " } });
    fireEvent.click(screen.getByRole("button", { name: "Rename" }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledWith([{ mac: "B", name: "Heater" }]));
  });

  it("reserves the current address unless it is edited", async () => {
    const onSubmit = vi.fn();
    render(<ReserveRows clients={two} onSubmit={onSubmit} />);
    fireEvent.click(screen.getByRole("button", { name: "Reserve 2" }));
    await waitFor(() =>
      expect(onSubmit).toHaveBeenCalledWith([
        { mac: "A", ip: "192.168.68.9" },
        { mac: "B", ip: "192.168.68.10" },
      ]),
    );
  });
});
