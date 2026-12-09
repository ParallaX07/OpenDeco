import { zodResolver } from "@hookform/resolvers/zod";
import {
  MAIN_SECURITIES,
  WIFI_CONFIRM,
  passwordSchema,
  ssidSchema,
  type WifiView,
} from "@shared/schemas/wifi";
import { useQueryClient } from "@tanstack/react-query";
import { queryKeys } from "@shared/query-keys";
import { useState } from "react";
import { Controller, useForm } from "react-hook-form";
import { toast } from "sonner";
import { z } from "zod";
import { Freshness } from "@/components/Freshness";
import { SubPageBar } from "@/components/PageHeader";
import { Unavailable } from "@/components/shell/Unavailable";
import { TypedConfirmDialog } from "@/components/TypedConfirmDialog";
import { Button } from "@/components/ui/button";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { WritesOffNote } from "@/components/WritesOffNote";
import { useWritesOn } from "@/hooks/useWritesOn";
import { toastFirstFieldError } from "@/lib/forms";
import { SECURITY_LABELS, clockToMinutes, minutesToClock } from "@/lib/wifi";
import { Card, ChoiceRow, InfoRow, SectionLabel, SwitchRow } from "../ipv6/rows";
import { EditPanel, MainConfirm, PasswordRow, Segmented } from "./parts";
import {
  useJobActive,
  useSaveMain,
  useSaveSchedule,
  useWifi,
  useWifiPasswords,
  type MainChange,
  type ScheduleChange,
} from "./useWifi";

const editSchema = z.object({
  ssid: ssidSchema,
  // Blank keeps the current password.
  password: passwordSchema.or(z.literal("")),
  security: z.enum(MAIN_SECURITIES),
});
type EditValues = z.infer<typeof editSchema>;

function EditForm(p: { view: WifiView; onSubmit: (change: MainChange) => void }) {
  const f = useForm<EditValues>({
    resolver: zodResolver(editSchema),
    defaultValues: {
      ssid: p.view.main.ssid ?? "",
      password: "",
      security: (p.view.main.security as EditValues["security"]) ?? "wpa2",
    },
  });
  return (
    <form
      noValidate
      onSubmit={f.handleSubmit((v) => {
        const change: MainChange = {};
        if (v.ssid !== p.view.main.ssid) change.ssid = v.ssid;
        if (v.password) change.password = v.password;
        if (v.security !== p.view.main.security) change.security = v.security;
        if (Object.keys(change).length === 0) return void toast.error("Nothing to change");
        p.onSubmit(change);
      }, toastFirstFieldError)}
    >
      <FieldGroup className="gap-3">
        <Field>
          <FieldLabel htmlFor="main-ssid">Network Name (SSID)</FieldLabel>
          <Input
            id="main-ssid"
            className="h-11"
            autoComplete="off"
            spellCheck={false}
            {...f.register("ssid")}
          />
        </Field>
        <Field>
          <FieldLabel htmlFor="main-password">Password</FieldLabel>
          <Input
            id="main-password"
            className="h-11"
            autoComplete="off"
            spellCheck={false}
            placeholder="Leave blank to keep the current one"
            {...f.register("password")}
          />
        </Field>
        <Field>
          <FieldLabel id="main-security">Security</FieldLabel>
          <Controller
            control={f.control}
            name="security"
            render={({ field }) => (
              <Segmented
                label="Security"
                value={field.value}
                onChange={field.onChange}
                options={MAIN_SECURITIES.map((s) => ({ value: s, label: SECURITY_LABELS[s] }))}
              />
            )}
          />
        </Field>
        <Button type="submit" size="pill" className="w-full">
          Continue
        </Button>
      </FieldGroup>
    </form>
  );
}

const BANDS = [
  { key: "band2_4", label: "2.4 GHz" },
  { key: "band5_1", label: "5 GHz" },
] as const;

function MainNetwork(p: { view: WifiView; writesOn: boolean; busy: boolean }) {
  const { main } = p.view;
  const save = useSaveMain();
  const qc = useQueryClient();
  const [shown, setShown] = useState(false);
  const pw = useWifiPasswords(shown);
  const [editing, setEditing] = useState(false);
  const [pending, setPending] = useState<{ change: MainChange; summary: string } | null>(null);
  const locked = !p.writesOn || p.busy || save.isPending;

  const toggleShown = () => {
    // Hiding drops the password from the cache at once.
    if (shown) qc.removeQueries({ queryKey: queryKeys.wifiPasswords });
    setShown(!shown);
  };
  const ask = (change: MainChange, summary: string) => setPending({ change, summary });
  const dirtyLabel = (c: MainChange) =>
    [
      c.ssid !== undefined && `name to "${c.ssid}"`,
      c.password !== undefined && "the password",
      c.security !== undefined && `security to ${SECURITY_LABELS[c.security]}`,
    ]
      .filter(Boolean)
      .join(", ");

  return (
    <>
      <SectionLabel>Wi-Fi Network</SectionLabel>
      <Card>
        <InfoRow label="Network Name (SSID)" value={main.ssid} />
        <PasswordRow
          hasPassword
          shown={shown}
          onToggle={toggleShown}
          value={pw.data?.main}
          loading={pw.isPending}
        />
        <InfoRow
          label="Security"
          value={main.security ? (SECURITY_LABELS[main.security] ?? main.security) : null}
        />
        <SwitchRow
          label="Hide Network"
          checked={main.hidden ?? false}
          disabled={locked || main.hidden === null}
          onChange={(hidden) =>
            ask(
              { hidden },
              hidden
                ? "The network stops announcing its name; devices must type it to join."
                : "The network announces its name again.",
            )
          }
        />
        <ChoiceRow
          label="Edit"
          value="Name, password, security"
          onClick={() => setEditing(true)}
          disabled={locked}
        />
      </Card>
      <SectionLabel>Band</SectionLabel>
      <Card>
        {BANDS.map((b) => (
          <SwitchRow
            key={b.key}
            label={b.label}
            checked={main.bands[b.key] ?? false}
            disabled={locked || main.bands[b.key] === null}
            onChange={(bandEnabled) =>
              ask(
                { band: b.key, bandEnabled },
                `${bandEnabled ? "Turns on" : "Turns off"} the ${b.label} band.`,
              )
            }
          />
        ))}
      </Card>

      <EditPanel open={editing} onOpenChange={setEditing} title="Wi-Fi Settings">
        <EditForm
          view={p.view}
          onSubmit={(change) => {
            setEditing(false);
            ask(change, `Changes ${dirtyLabel(change)}.`);
          }}
        />
      </EditPanel>
      <MainConfirm
        open={pending !== null}
        onOpenChange={(o) => !o && setPending(null)}
        ssid={pending?.change.ssid ?? main.ssid ?? ""}
        password={pending?.change.password}
        hidden={pending?.change.hidden ?? main.hidden ?? false}
        summary={pending?.summary ?? ""}
        confirmWord={WIFI_CONFIRM}
        pending={save.isPending}
        onConfirm={(confirm) => {
          if (pending) save.mutate({ ...pending.change, confirm });
          setPending(null);
        }}
      />
    </>
  );
}

const TIME_PLACEHOLDER = "--:--";

function ScheduleForm(p: {
  schedule: NonNullable<WifiView["schedule"]>;
  onSubmit: (v: ScheduleChange) => void;
}) {
  const f = useForm({
    defaultValues: {
      enabled: p.schedule.enabled,
      begin: minutesToClock(p.schedule.timeBegin),
      end: minutesToClock(p.schedule.timeEnd),
      keep24GhzOn: p.schedule.keep24GhzOn,
    },
  });
  return (
    <form
      noValidate
      onSubmit={f.handleSubmit((v) => {
        const timeBegin = clockToMinutes(v.begin);
        const timeEnd = clockToMinutes(v.end);
        if (timeBegin === null || timeEnd === null) {
          return toastFirstFieldError({ begin: { type: "x", message: "Enter both times" } });
        }
        p.onSubmit({ enabled: v.enabled, timeBegin, timeEnd, keep24GhzOn: v.keep24GhzOn });
      })}
    >
      <FieldGroup className="gap-3">
        <Card>
          <Controller
            control={f.control}
            name="enabled"
            render={({ field }) => (
              <SwitchRow label="Wi-Fi Schedule" checked={field.value} onChange={field.onChange} />
            )}
          />
        </Card>
        <div className="flex gap-3">
          <Field className="min-w-0 flex-1">
            <FieldLabel htmlFor="sched-begin">Wi-Fi off from</FieldLabel>
            <Input
              id="sched-begin"
              type="time"
              className="h-11"
              placeholder={TIME_PLACEHOLDER}
              {...f.register("begin")}
            />
          </Field>
          <Field className="min-w-0 flex-1">
            <FieldLabel htmlFor="sched-end">until</FieldLabel>
            <Input
              id="sched-end"
              type="time"
              className="h-11"
              placeholder={TIME_PLACEHOLDER}
              {...f.register("end")}
            />
          </Field>
        </div>
        <Card>
          <Controller
            control={f.control}
            name="keep24GhzOn"
            render={({ field }) => (
              <SwitchRow
                label="Keep 2.4 GHz on"
                helper="Only the 5 GHz band goes off."
                checked={field.value}
                onChange={field.onChange}
              />
            )}
          />
        </Card>
        <p className="text-[13px] text-ink-muted">
          Times are in the router's own time zone, as it reports them.
        </p>
        <Button type="submit" size="pill" className="w-full">
          Continue
        </Button>
      </FieldGroup>
    </form>
  );
}

// The M4's Deco app has no Wi-Fi Schedule screen, and only a disabled write-back has run on the
// M4 (2026-12-09), so the gate refuses the write: the row shows the schedule and says why.
const SCHEDULE_NOTE =
  "A panel extra: the Deco app has no Wi-Fi Schedule on the M4. Changing it is not available yet: it is not verified on the M4. Router time zone.";

function Schedule(p: { view: WifiView; writesOn: boolean; busy: boolean }) {
  const { schedule } = p.view;
  const save = useSaveSchedule();
  const [editing, setEditing] = useState(false);
  const [toConfirm, setToConfirm] = useState<ScheduleChange | null>(null);
  if (!schedule) return null;
  return (
    <>
      <SectionLabel>Wi-Fi Schedule</SectionLabel>
      <Card>
        <ChoiceRow
          label="Wi-Fi Schedule"
          value={
            schedule.enabled
              ? `Off ${minutesToClock(schedule.timeBegin)} to ${minutesToClock(schedule.timeEnd)}`
              : "Disabled"
          }
          onClick={() => setEditing(true)}
          disabled
        />
      </Card>
      <p className="px-1 text-[13px] text-ink-muted">{SCHEDULE_NOTE}</p>
      <EditPanel open={editing} onOpenChange={setEditing} title="Wi-Fi Schedule">
        <ScheduleForm
          schedule={schedule}
          onSubmit={(v) => {
            setEditing(false);
            setToConfirm(v);
          }}
        />
      </EditPanel>
      <TypedConfirmDialog
        open={toConfirm !== null}
        onOpenChange={(o) => !o && setToConfirm(null)}
        title="Change the Wi-Fi schedule?"
        description={
          <p>
            {toConfirm?.enabled
              ? `Wi-Fi switches off from ${minutesToClock(toConfirm.timeBegin)} to ${minutesToClock(toConfirm.timeEnd)} every day (router time zone)${toConfirm.keep24GhzOn ? ", except 2.4 GHz" : ""}. Devices on Wi-Fi lose their connection during that time.`
              : "The schedule is switched off; Wi-Fi stays on all day."}
          </p>
        }
        expected={WIFI_CONFIRM}
        confirmLabel="Apply"
        pending={save.isPending}
        onConfirm={(confirm) => {
          if (toConfirm) save.mutate({ ...toConfirm, confirm });
          setToConfirm(null);
        }}
      />
    </>
  );
}

export function WifiSettingsScreen() {
  const wifi = useWifi();
  const writesOn = useWritesOn("wifi");
  const busy = useJobActive();
  const view = wifi.data;
  return (
    <div className="max-w-160">
      <SubPageBar title="Wi-Fi Settings" />
      <Freshness readAt={view?.readAt} stale={view?.stale || wifi.isError} />
      <div className="flex flex-col gap-3">
        {wifi.isPending ? (
          <div className="flex flex-col gap-3" aria-busy="true">
            <Skeleton className="h-60 w-full rounded-2xl" />
            <Skeleton className="h-28 w-full rounded-2xl" />
          </div>
        ) : view ? (
          <>
            <WritesOffNote area="wifi" show={!writesOn} />
            <MainNetwork view={view} writesOn={writesOn} busy={busy} />
            <Schedule view={view} writesOn={writesOn} busy={busy} />
          </>
        ) : (
          <Unavailable error={wifi.error} />
        )}
      </div>
    </div>
  );
}
