import { zodResolver } from "@hookform/resolvers/zod";
import { minutesToTime, timeToMinutes, WEEKDAYS } from "@shared/schemas/nodes";
import {
  needsClient,
  SCHEDULE_ACTION_LABELS,
  SCHEDULE_ACTIONS,
  SCHEDULE_AREAS,
  scheduleSaveSchema,
  type ScheduleSave,
  type SchedulesView,
  type ScheduleView,
} from "@shared/schemas/schedules";
import { Controller, useForm, useWatch } from "react-hook-form";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { FormFooter } from "@/components/FormFooter";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { FormDialog } from "@/features/clients/dialogs";
import { toastFirstFieldError } from "@/lib/forms";
import { Info } from "lucide-react";
import { actionText, whenText } from "./text";

export type DeviceChoice = { mac: string; name: string };

const blockNote = (creatorKnown: boolean) =>
  (creatorKnown
    ? "Only the device that made the schedule is protected automatically."
    : "This device can't be identified (as on the computer running the panel), so it is not remembered as the maker.") +
  " Mark other important devices, such as your phone, as Protected on their device screen.";

const MISSED_NOTE =
  "A missed unblock (panel off at that time) is not caught up: the device stays blocked until you unblock it by hand. A scheduled unblock also lifts a block made by hand.";

export function ScheduleForm(p: {
  // null: a new schedule.
  schedule: ScheduleView | null;
  zone: string;
  areas: SchedulesView["areas"];
  devices: readonly DeviceChoice[];
  // Whether the panel can tell which device this browser is on.
  meKnown: boolean;
  pending: boolean;
  onSubmit: (body: ScheduleSave) => void;
  onDelete?: () => void;
}) {
  const s = p.schedule;
  const f = useForm<ScheduleSave>({
    resolver: zodResolver(scheduleSaveSchema),
    defaultValues: {
      action: s?.action ?? (p.areas.wifi || !p.areas.clients ? "guest_off" : "block"),
      days: s?.days ?? [0, 1, 2, 3, 4, 5, 6],
      time: s?.time ?? 23 * 60,
    },
  });
  const [action, days, time, mac] = useWatch({
    control: f.control,
    name: ["action", "days", "time", "mac"],
  });
  // An edit of a client schedule may keep its device; its address is never sent here.
  const keeps = s !== null && needsClient(s.action);
  const target = p.devices.find((d) => d.mac === mac)?.name ?? (keeps ? s.targetName : null);
  const areaOn = p.areas[SCHEDULE_AREAS[action]];
  const note =
    action === "block"
      ? `${MISSED_NOTE} ${blockNote((s?.action === "block" && s.creatorKnown) || p.meKnown)}`
      : action === "unblock"
        ? MISSED_NOTE
        : action === "guest_on"
          ? "Runs only while the Guest Network uses Security WPA2 with Allow Local Access off (More, Guest Network)."
          : null;

  const submit = (body: ScheduleSave) => {
    if (!needsClient(body.action)) return p.onSubmit({ ...body, mac: undefined });
    if (!body.mac && !keeps) return f.setError("mac", { message: "Pick a device" });
    p.onSubmit(body);
  };

  return (
    <form
      onSubmit={f.handleSubmit(submit, toastFirstFieldError)}
      noValidate
      className="flex flex-col gap-3"
    >
      <FieldGroup className="gap-3">
        <Field>
          <FieldLabel htmlFor="sch-action">What to do</FieldLabel>
          <NativeSelect id="sch-action" className="w-full" {...f.register("action")}>
            {SCHEDULE_ACTIONS.map((a) => (
              <NativeSelectOption key={a} value={a} disabled={!p.areas[SCHEDULE_AREAS[a]]}>
                {SCHEDULE_ACTION_LABELS[a]}
                {p.areas[SCHEDULE_AREAS[a]] ? "" : " (writes off)"}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </Field>
        {/* Kept in place for every action, so the form does not jump. */}
        <Field>
          <FieldLabel htmlFor="sch-device">Device</FieldLabel>
          <NativeSelect
            id="sch-device"
            className="w-full"
            disabled={!needsClient(action)}
            value={needsClient(action) ? (mac ?? "") : ""}
            onChange={(e) => f.setValue("mac", e.target.value || undefined)}
          >
            <NativeSelectOption value="">
              {!needsClient(action)
                ? "Not needed"
                : keeps
                  ? `${s.targetName ?? "The chosen device"} (no change)`
                  : "Pick a device"}
            </NativeSelectOption>
            {needsClient(action) &&
              p.devices.map((d) => (
                <NativeSelectOption key={d.mac} value={d.mac}>
                  {d.name}
                </NativeSelectOption>
              ))}
          </NativeSelect>
        </Field>
        <Field>
          <FieldLabel id="sch-days">Days</FieldLabel>
          <Controller
            control={f.control}
            name="days"
            render={({ field }) => (
              <ToggleGroup
                multiple
                aria-labelledby="sch-days"
                value={field.value.map(String)}
                onValueChange={(v) => field.onChange(v.map(Number).sort((a, b) => a - b))}
                spacing={1}
                className="w-full"
              >
                {WEEKDAYS.map((d, i) => (
                  <ToggleGroupItem
                    key={d}
                    value={String(i)}
                    aria-label={d}
                    className="h-11 min-w-0 flex-1 px-0 md:h-11 data-pressed:bg-brand data-pressed:text-brand-fg dark:data-pressed:bg-brand"
                  >
                    {d.slice(0, 2)}
                  </ToggleGroupItem>
                ))}
              </ToggleGroup>
            )}
          />
        </Field>
        <Field>
          <FieldLabel htmlFor="sch-time">Time ({p.zone})</FieldLabel>
          <Controller
            control={f.control}
            name="time"
            render={({ field }) => (
              <Input
                id="sch-time"
                type="time"
                className="tabular-nums"
                defaultValue={minutesToTime(field.value)}
                onChange={(e) => field.onChange(timeToMinutes(e.target.value) ?? -1)}
              />
            )}
          />
        </Field>
      </FieldGroup>
      {/* Holds the longest note, so changing the action does not move Save. */}
      <div className="flex min-h-52 flex-col gap-3">
        <p className="min-h-10 text-[13px] text-ink-muted" data-testid="schedule-summary">
          {days.length > 0 && time >= 0
            ? `The panel will send "${actionText(action, target)}": ${whenText(days, time, p.zone)}.`
            : "Pick at least one day and a time."}
          {areaOn ? "" : " Changes to it are off, so it cannot be saved."}
          {s && !s.enabled ? " This schedule is off and saving keeps it off." : ""}
        </p>
        {note ? (
          <Alert variant="warning" role="note" data-testid="schedule-block-note">
            <Info aria-hidden />
            <AlertDescription>{note}</AlertDescription>
          </Alert>
        ) : null}
      </div>
      <FormFooter>
        {p.onDelete ? (
          <Button
            type="button"
            variant="ghost"
            size="pill"
            className="text-danger"
            onClick={p.onDelete}
          >
            Delete schedule
          </Button>
        ) : null}
        <Button type="submit" size="pill" disabled={p.pending || !areaOn}>
          Save
        </Button>
      </FormFooter>
    </form>
  );
}

export function ScheduleDialog(
  p: Omit<React.ComponentProps<typeof ScheduleForm>, "schedule"> & {
    // undefined: closed. null: a new schedule.
    schedule: ScheduleView | null | undefined;
    onClose: () => void;
  },
) {
  const { schedule, onClose, ...form } = p;
  return (
    <FormDialog
      open={schedule !== undefined}
      onOpenChange={(o) => !o && onClose()}
      title={schedule ? "Edit schedule" : "Add a schedule"}
    >
      {schedule !== undefined ? (
        // A fresh form per target, so nothing carries over.
        <ScheduleForm key={schedule?.id ?? "new"} schedule={schedule} {...form} />
      ) : null}
    </FormDialog>
  );
}
