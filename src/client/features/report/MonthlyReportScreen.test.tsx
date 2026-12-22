// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { formatKb, MonthView, reportDate, ReportSetting } from "./MonthlyReportScreen";

afterEach(cleanup);

const month = {
  year: 2026,
  month: 12,
  totalKb: null,
  dailyKb: [],
  topClients: [{ mac: "AA-BB-CC-00-00-10", name: "Printer", kb: 2048 }],
  dailyClients: [],
  newClients: [],
  scans: null,
  optimizations: null,
};

describe("Monthly Report", () => {
  it("labels units in 1024 steps and writes dates day first", () => {
    expect([formatKb(900), formatKb(2048), formatKb(3 * 1024 ** 2)]).toEqual([
      "900 KB",
      "2.0 MB",
      "3.00 GB",
    ]);
    expect(reportDate("2026-12-2")).toBe("2 Dec 2026");
    expect(reportDate("soon")).toBe("soon");
  });

  it("shows nothing for what the Deco left out", () => {
    render(<MonthView month={month} />);
    expect(screen.getByText("Printer")).toBeTruthy();
    expect(screen.queryByText("Total traffic")).toBeNull();
    expect(screen.queryByText("Scans")).toBeNull();
    expect(screen.queryByText("New devices")).toBeNull();
  });

  it("warns before turning recording off", async () => {
    const onSet = vi.fn();
    render(
      <ReportSetting
        setting={{ enabled: true, writable: { ok: true, reason: null } }}
        writesOn
        pending={false}
        onSet={onSet}
      />,
    );
    fireEvent.click(screen.getByRole("switch"));
    expect((await screen.findByRole("dialog")).textContent).toContain("might be lost");
    expect(onSet).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Turn off" }));
    expect(onSet).toHaveBeenCalledWith(false);
  });
});
