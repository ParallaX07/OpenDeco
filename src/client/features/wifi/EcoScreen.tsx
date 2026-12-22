import { zodResolver } from "@hookform/resolvers/zod";
import { ecoRequestSchema, type EcoView } from "@shared/schemas/wifi";
import { useState } from "react";
import { Controller, useForm } from "react-hook-form";
import type { z } from "zod";
import { Freshness } from "@/components/Freshness";
import { SubPageBar } from "@/components/PageHeader";
import { Unavailable } from "@/components/shell/Unavailable";
import { Button } from "@/components/ui/button";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Skeleton } from "@/components/ui/skeleton";
import { WritesOffNote } from "@/components/WritesOffNote";
import { useWritesOn } from "@/hooks/useWritesOn";
import { toastFirstFieldError } from "@/lib/forms";
import { minutesToClock } from "@/lib/wifi";
import { Card, InfoRow, SwitchRow } from "../ipv6/rows";
import { NotVerified } from "./NotVerified";
import { TimeField } from "./TimeField";
import { WifiSchedule } from "./WifiSchedule";
import { EditPanel, Segmented } from "./parts";
import { useEco, useJobActive, useSaveEco, useWifi } from "./useWifi";

type Eco = NonNullable<EcoView["eco"]>;
type Values = z.infer<typeof ecoRequestSchema>;

const MODES = [
  { value: "all_day", label: "All day" },
  { value: "custom", label: "Custom" },
] as const;

const values = (e: Eco): Values => ({
  enabled: e.enabled,
  scheduleMode: e.scheduleMode === "custom" ? "custom" : "all_day",
  timeBegin: e.timeBegin,
  timeEnd: e.timeEnd,
});

function EcoForm(p: { eco: Eco; onSubmit: (v: Values) => void }) {
  const f = useForm<Values>({
    resolver: zodResolver(ecoRequestSchema),
    defaultValues: values(p.eco),
  });
  const mode = f.watch("scheduleMode");
  return (
    <form noValidate onSubmit={f.handleSubmit(p.onSubmit, toastFirstFieldError)}>
      <FieldGroup className="gap-3">
        <Field>
          <FieldLabel>Time</FieldLabel>
          <Controller
            control={f.control}
            name="scheduleMode"
            render={({ field }) => (
              <Segmented
                label="Time"
                value={field.value}
                onChange={field.onChange}
                options={[...MODES]}
              />
            )}
          />
        </Field>
        {mode === "custom" && (
          <>
            <Controller
              control={f.control}
              name="timeBegin"
              render={({ field }) => <TimeField id="eco-from" label="Start" {...field} />}
            />
            <Controller
              control={f.control}
              name="timeEnd"
              render={({ field }) => <TimeField id="eco-to" label="End" {...field} />}
            />
          </>
        )}
        <Button type="submit" size="pill" className="w-full">
          Save
        </Button>
      </FieldGroup>
    </form>
  );
}

function EcoBody({ eco, verified }: { eco: Eco; verified: boolean }) {
  const save = useSaveEco();
  const writesOn = useWritesOn("eco");
  const busy = useJobActive();
  const [editing, setEditing] = useState(false);
  const locked = !writesOn || busy || save.isPending || !verified;
  return (
    <>
      <WritesOffNote area="eco" show={!writesOn} />
      <Card>
        <SwitchRow
          label="ECO Mode"
          helper="2.4 GHz only. Devices may drop for 15-30 s when it switches."
          checked={eco.enabled}
          disabled={locked}
          onChange={(enabled) => save.mutate({ ...values(eco), enabled })}
        />
        <InfoRow
          label="Time"
          value={
            eco.scheduleMode === "custom"
              ? `${minutesToClock(eco.timeBegin)} to ${minutesToClock(eco.timeEnd)}, router time`
              : "All day"
          }
        />
      </Card>
      <NotVerified show={!verified} />
      <Button
        size="pill"
        variant="secondary"
        className="w-full"
        disabled={locked}
        onClick={() => setEditing(true)}
      >
        Edit
      </Button>
      <EditPanel open={editing} onOpenChange={setEditing} title="ECO Mode">
        <EcoForm
          eco={eco}
          onSubmit={(v) => {
            setEditing(false);
            save.mutate(v);
          }}
        />
      </EditPanel>
    </>
  );
}

export function EcoScreen() {
  const eco = useEco();
  const wifi = useWifi();
  const view = eco.data;
  return (
    <div className="max-w-160">
      <SubPageBar title="ECO Mode" />
      <Freshness readAt={view?.readAt} stale={view?.stale || eco.isError} />
      <div className="flex flex-col gap-3">
        {eco.isPending || wifi.isPending ? (
          <div className="flex flex-col gap-3" aria-busy="true">
            <Skeleton className="h-36 w-full rounded-2xl" />
            <Skeleton className="h-16 w-full rounded-2xl" />
          </div>
        ) : view ? (
          <>
            {view.eco ? (
              <EcoBody eco={view.eco} verified={view.verified} />
            ) : (
              <p className="px-1 text-sm text-ink-muted">Not reported by this Deco.</p>
            )}
            {wifi.data && <WifiSchedule view={wifi.data} />}
          </>
        ) : (
          <Unavailable error={eco.error} />
        )}
      </div>
    </div>
  );
}
