// @vitest-environment jsdom
import type { SchedulesView } from "@shared/schemas/schedules";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { ScheduleForm } from "./ScheduleDialog";
import { SchedulesList } from "./SchedulesScreen";

afterEach(cleanup);

const view: SchedulesView = {
  zone: "Europe/London",
  areas: { wifi: false, clients: true },
  max: 20,
  graceMinutes: 5,
  schedules: [
    {
      id: 1,
      action: "guest_off",
      targetName: null,
      days: [0, 1],
      time: 1380,
      zone: "Europe/London",
      enabled: true,
      areaOn: false,
      creatorKnown: false,
      nextRunAt: Date.parse("2026-12-28T23:00:00Z"),
      pausedReason: null,
      lastRun: null,
    },
  ],
  runs: [],
  broken: [],
};

describe("SchedulesList", () => {
  it("says plainly that a schedule whose area is off will be skipped", () => {
    const onToggle = vi.fn();
    render(
      <SchedulesList
        view={view}
        pending={false}
        onAdd={() => {}}
        onEdit={() => {}}
        onToggle={onToggle}
        onDeleteBroken={() => {}}
      />,
    );
    expect(document.body.textContent).toContain("Mon, Tue at 23:00 (Europe/London)");
    expect(document.body.textContent).toContain("Changes to Wi-Fi are off: it will be skipped.");
    fireEvent.click(screen.getByRole("switch", { name: "Turn Guest Network off schedule" }));
    expect(onToggle.mock.calls[0]![1]).toBe(false);
  });
});

describe("Recent runs", () => {
  it("says a skipped or missed unblock leaves the device blocked, and nothing for a done one", () => {
    const run = { scheduleId: 1, targetName: "TV", dueAt: 0, detail: null };
    render(
      <SchedulesList
        view={{
          ...view,
          runs: [
            { ...run, id: 1, action: "unblock", status: "missed" },
            { ...run, id: 2, action: "unblock", status: "done" },
            { ...run, id: 3, action: "block", status: "missed" },
          ],
        }}
        pending={false}
        onAdd={() => {}}
        onEdit={() => {}}
        onToggle={() => {}}
        onDeleteBroken={() => {}}
      />,
    );
    expect(screen.getAllByText(/may still be blocked/)).toHaveLength(1);
  });
});

describe("ScheduleForm", () => {
  it("names what will be sent and when, and needs a device for a block", async () => {
    const onSubmit = vi.fn();
    render(
      <ScheduleForm
        schedule={null}
        zone="Europe/London"
        areas={{ wifi: false, clients: true }}
        devices={[{ mac: "AA-BB-CC-00-00-01", name: "TV" }]}
        meKnown={false}
        pending={false}
        onSubmit={onSubmit}
      />,
    );
    const summary = () => screen.getByTestId("schedule-summary").textContent;
    expect(summary()).toContain('"Block a client": Every day at 23:00 (Europe/London)');
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(summary()).toBeTruthy());
    expect(onSubmit).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText("Device"), {
      target: { value: "AA-BB-CC-00-00-01" },
    });
    expect(summary()).toContain('"Block TV"');
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalled());
    expect(onSubmit.mock.calls[0]![0]).toEqual({
      action: "block",
      mac: "AA-BB-CC-00-00-01",
      days: [0, 1, 2, 3, 4, 5, 6],
      time: 1380,
    });
  });

  it("says who a block protects, and that saving an off schedule keeps it off", () => {
    const form = (meKnown: boolean, schedule: SchedulesView["schedules"][number] | null) => (
      <ScheduleForm
        schedule={schedule}
        zone="Europe/London"
        areas={{ wifi: false, clients: true }}
        devices={[]}
        meKnown={meKnown}
        pending={false}
        onSubmit={() => {}}
      />
    );
    const note = () => screen.getByTestId("schedule-block-note").textContent;
    const { unmount } = render(form(true, null));
    expect(note()).toContain("Only the device that made the schedule is protected automatically");
    expect(note()).toContain("such as your phone, as Protected");
    unmount();
    const off = { ...view.schedules[0]!, action: "block" as const, enabled: false };
    render(form(false, off));
    expect(note()).toContain("can't be identified");
    expect(screen.getByTestId("schedule-summary").textContent).toContain("saving keeps it off");
  });
});
