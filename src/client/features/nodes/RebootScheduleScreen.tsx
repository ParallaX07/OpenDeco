import { zodResolver } from "@hookform/resolvers/zod";
import {
  REBOOT_CONFIRM,
  SCHEDULE_MODES,
  WEEKDAYS,
  minutesToTime,
  scheduleFieldsSchema,
  timeToMinutes,
  type RebootScheduleView,
  type ScheduleFields,
} from "@shared/schemas/nodes";
import { useMemo, useState } from "react";
import { useForm } from "react-hook-form";
import { TypedConfirmDialog } from "@/components/TypedConfirmDialog";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { OptionPicker } from "@/features/ipv6/OptionPicker";
import { Card, ChoiceRow, SwitchRow } from "@/features/ipv6/rows";
import { Shell } from "@/features/wan/AdvancedScreens";
import { toastFirstFieldError } from "@/lib/forms";
import { useEntrance } from "@/lib/useEntrance";
import { cn } from "cn";
import { useRebootSchedule, useSaveSchedule } from "./useNodes";

const MODE_LABELS = { every_day: "Every Day", every_week: "Every Week" } as const;
type DayValue = (typeof WEEKDAYS)[number];

function ScheduleForm({
  view,
  writesOn,
  entrance,
}: {
  view: RebootScheduleView;
  writesOn: boolean;
  entrance?: string;
}) {
  const save = useSaveSchedule();
  const values = useMemo<ScheduleFields>(
    () => ({ enabled: view.enabled, mode: view.mode, day: view.day, time: view.time }),
    [view.enabled, view.mode, view.day, view.time],
  );
  const f = useForm<ScheduleFields>({
    resolver: zodResolver(scheduleFieldsSchema),
    values,
    resetOptions: { keepDirtyValues: true },
  });
  const [picker, setPicker] = useState<"mode" | "day" | null>(null);
  const [toConfirm, setToConfirm] = useState<ScheduleFields | null>(null);
  const w = f.watch();
  const off = !writesOn || !w.enabled;
  return (
    <form
      className={cn("flex flex-col gap-3", entrance)}
      noValidate
      onSubmit={f.handleSubmit((v) => setToConfirm(v), toastFirstFieldError)}
    >
      <Card>
        <SwitchRow
          label="Reboot Schedule"
          helper="Restarts the whole network."
          checked={w.enabled}
          onChange={(v) => f.setValue("enabled", v, { shouldDirty: true })}
          disabled={!writesOn}
        />
      </Card>
      <Card>
        <ChoiceRow
          label="Repeat"
          value={MODE_LABELS[w.mode]}
          disabled={off}
          onClick={() => setPicker("mode")}
        />
        {w.mode === "every_week" && (
          <ChoiceRow
            label="Day"
            value={WEEKDAYS[w.day] ?? ""}
            disabled={off}
            onClick={() => setPicker("day")}
          />
        )}
        <FieldGroup className="gap-3 px-4 py-3">
          <Field>
            <FieldLabel htmlFor="reboot-time">Time</FieldLabel>
            <Input
              id="reboot-time"
              type="time"
              disabled={off}
              value={minutesToTime(w.time)}
              onChange={(e) => {
                const time = timeToMinutes(e.target.value);
                if (time !== null) f.setValue("time", time, { shouldDirty: true });
              }}
            />
            <FieldDescription>Router time.</FieldDescription>
          </Field>
        </FieldGroup>
      </Card>
      <Button
        type="submit"
        size="pill"
        className="w-full disabled:bg-surface-2 disabled:text-ink-muted disabled:opacity-100"
        disabled={!writesOn || !f.formState.isDirty || save.isPending}
      >
        Save
      </Button>
      <OptionPicker
        open={picker === "mode"}
        onOpenChange={(o) => !o && setPicker(null)}
        title="Repeat"
        value={w.mode}
        options={SCHEDULE_MODES.map((m) => ({ value: m, label: MODE_LABELS[m] }))}
        onSelect={(v) => f.setValue("mode", v, { shouldDirty: true })}
      />
      <OptionPicker<DayValue>
        open={picker === "day"}
        onOpenChange={(o) => !o && setPicker(null)}
        title="Day"
        value={WEEKDAYS[w.day] ?? "Monday"}
        options={WEEKDAYS.map((d) => ({ value: d, label: d }))}
        onSelect={(d) => f.setValue("day", WEEKDAYS.indexOf(d), { shouldDirty: true })}
      />
      <TypedConfirmDialog
        open={toConfirm !== null}
        onOpenChange={(o) => !o && setToConfirm(null)}
        title="Save Reboot Schedule"
        description={
          <p>
            {toConfirm?.enabled
              ? `The whole network will restart ${toConfirm.mode === "every_day" ? "every day" : `every ${WEEKDAYS[toConfirm.day]}`} at ${minutesToTime(toConfirm.time)} (router time). The internet is down for a few minutes each time.`
              : "The scheduled restart is turned off."}
          </p>
        }
        expected={REBOOT_CONFIRM}
        confirmLabel="Save"
        pending={save.isPending}
        onConfirm={(confirm) => {
          const settings = toConfirm!;
          setToConfirm(null);
          save.mutate({ settings, confirm }, { onSuccess: () => f.reset(settings) });
        }}
      />
    </form>
  );
}

export function RebootScheduleScreen() {
  const q = useRebootSchedule();
  const entrance = useEntrance(!!q.data);
  return (
    <Shell title="Reboot Schedule" area="reboot-schedule" q={q} backTo="/more/system">
      {(writesOn) =>
        q.data && <ScheduleForm view={q.data} writesOn={writesOn} entrance={entrance} />
      }
    </Shell>
  );
}
