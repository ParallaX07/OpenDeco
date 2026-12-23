import { zodResolver } from "@hookform/resolvers/zod";
import {
  SCHEDULE_CONFIRM,
  scheduleRequestSchema,
  type WifiScheduleView,
} from "@shared/schemas/wifi";
import { useState } from "react";
import { Controller, useForm, type Control } from "react-hook-form";
import type { z } from "zod";
import { TypedConfirmDialog } from "@/components/TypedConfirmDialog";
import { Button } from "@/components/ui/button";
import { FieldGroup } from "@/components/ui/field";
import { WritesOffNote } from "@/components/WritesOffNote";
import { useWritesOn } from "@/hooks/useWritesOn";
import { toastFirstFieldError } from "@/lib/forms";
import { minutesToClock } from "@/lib/wifi";
import { Card, SectionLabel, SwitchRow } from "../ipv6/rows";
import { NotVerified } from "./NotVerified";
import { TimeField } from "./TimeField";
import { EditPanel } from "./parts";
import { useJobActive, useSaveSchedule } from "./useWifi";

type Schedule = NonNullable<WifiScheduleView["schedule"]>;
type Values = z.infer<typeof scheduleRequestSchema>;

function Recovery() {
  return (
    <ol className="list-decimal pl-5">
      <li>Open this panel from a device wired to the main Deco and turn the schedule off.</li>
      <li>If you cannot, wait for the end time.</li>
    </ol>
  );
}

function ScheduleForm(p: { schedule: Schedule; onSubmit: (v: Values) => void }) {
  const f = useForm<Values>({
    resolver: zodResolver(scheduleRequestSchema),
    // The typed word comes from the confirmation that follows.
    defaultValues: { ...p.schedule, enabled: true, confirm: "" },
  });
  const control: Control<Values> = f.control;
  return (
    <form noValidate onSubmit={f.handleSubmit(p.onSubmit, toastFirstFieldError)}>
      <FieldGroup className="gap-3">
        <Controller
          control={control}
          name="timeBegin"
          render={({ field }) => <TimeField id="wifi-off-at" label="Wi-Fi off at" {...field} />}
        />
        <Controller
          control={control}
          name="timeEnd"
          render={({ field }) => <TimeField id="wifi-on-at" label="Wi-Fi on at" {...field} />}
        />
        <Controller
          control={control}
          name="keep24GhzOn"
          render={({ field }) => (
            <Card className="border border-line">
              <SwitchRow label="Keep 2.4 GHz on" checked={field.value} onChange={field.onChange} />
            </Card>
          )}
        />
        <Button type="submit" size="pill" className="w-full">
          Continue
        </Button>
      </FieldGroup>
    </form>
  );
}

// Lives inside ECO Mode, like the app.
export function WifiSchedule({ view }: { view: WifiScheduleView }) {
  const { schedule, verified } = view;
  const save = useSaveSchedule();
  const writesOn = useWritesOn("wifi");
  const busy = useJobActive() || save.isPending;
  const [editing, setEditing] = useState(false);
  const [pending, setPending] = useState<Values | null>(null);
  if (!schedule) return null;
  // Never offered on without a verified way off: the recovery steps below depend on it.
  const allowed = verified.scheduleOff && (schedule.enabled || verified.scheduleOn);
  return (
    <>
      <SectionLabel>Wi-Fi Schedule</SectionLabel>
      <WritesOffNote area="wifi" show={!writesOn} />
      <Card>
        <SwitchRow
          label="Wi-Fi Schedule"
          helper={
            schedule.enabled
              ? `Off ${minutesToClock(schedule.timeBegin)} to ${minutesToClock(schedule.timeEnd)}, router time`
              : "Disabled"
          }
          checked={schedule.enabled}
          disabled={!writesOn || busy || !allowed}
          onChange={(on) =>
            on ? setEditing(true) : setPending({ ...schedule, enabled: false, confirm: "" })
          }
        />
      </Card>
      <NotVerified show={!allowed} />
      <EditPanel open={editing} onOpenChange={setEditing} title="Wi-Fi Schedule">
        <ScheduleForm
          schedule={schedule}
          onSubmit={(v) => {
            setEditing(false);
            setPending(v);
          }}
        />
      </EditPanel>
      <TypedConfirmDialog
        open={pending !== null}
        onOpenChange={(o) => !o && setPending(null)}
        title={pending?.enabled ? "Turn Wi-Fi off on a schedule?" : "Turn the Wi-Fi Schedule off?"}
        description={
          pending?.enabled ? (
            <div className="flex flex-col gap-3">
              <p>
                {pending.keep24GhzOn ? "5 GHz turns off" : "All Wi-Fi turns off"} from{" "}
                {minutesToClock(pending.timeBegin)} to {minutesToClock(pending.timeEnd)} on every
                Deco. A Deco linked over Wi-Fi drops off with its wired devices.
              </p>
              <p>To get back in:</p>
              <Recovery />
            </div>
          ) : (
            <p>Wi-Fi stays on at all times.</p>
          )
        }
        expected={SCHEDULE_CONFIRM}
        confirmLabel="Apply"
        pending={save.isPending}
        onConfirm={(confirm) => {
          if (pending) save.mutate({ ...pending, confirm });
          setPending(null);
        }}
      />
    </>
  );
}
