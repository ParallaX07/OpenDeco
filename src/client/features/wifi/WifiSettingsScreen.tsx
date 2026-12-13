import { zodResolver } from "@hookform/resolvers/zod";
import { WIFI_CONFIRM, passwordSchema, ssidSchema, type WifiView } from "@shared/schemas/wifi";
import { useQueryClient } from "@tanstack/react-query";
import { queryKeys } from "@shared/query-keys";
import { useState } from "react";
import { useForm } from "react-hook-form";
import { toast } from "sonner";
import { z } from "zod";
import { Freshness } from "@/components/Freshness";
import { SubPageBar } from "@/components/PageHeader";
import { Unavailable } from "@/components/shell/Unavailable";
import { Button } from "@/components/ui/button";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { WritesOffNote } from "@/components/WritesOffNote";
import { useWritesOn } from "@/hooks/useWritesOn";
import { toastFirstFieldError } from "@/lib/forms";
import { SECURITY_LABELS, minutesToClock } from "@/lib/wifi";
import { Card, ChoiceRow, InfoRow, SectionLabel, SwitchRow } from "../ipv6/rows";
import { EditPanel, MainConfirm, PasswordRow } from "./parts";
import { useJobActive, useSaveMain, useWifi, useWifiPasswords, type MainChange } from "./useWifi";

const editSchema = z.object({
  ssid: ssidSchema,
  // Blank keeps the current password.
  password: passwordSchema.or(z.literal("")),
});
type EditValues = z.infer<typeof editSchema>;

function EditForm(p: { view: WifiView; onSubmit: (change: MainChange) => void }) {
  const f = useForm<EditValues>({
    resolver: zodResolver(editSchema),
    defaultValues: {
      ssid: p.view.main.ssid ?? "",
      password: "",
    },
  });
  return (
    <form
      noValidate
      onSubmit={f.handleSubmit((v) => {
        const change: MainChange = {};
        if (v.ssid !== p.view.main.ssid) change.ssid = v.ssid;
        if (v.password) change.password = v.password;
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
        <Button type="submit" size="pill" className="w-full">
          Continue
        </Button>
      </FieldGroup>
    </form>
  );
}

const BANDS = [
  { key: "band2_4", label: "2.4 GHz", note: undefined },
  {
    key: "band5_1",
    label: "5 GHz",
    note: "5 GHz carries the link between your Decos; not tested on the M4.",
  },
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
    [c.ssid !== undefined && `name to "${c.ssid}"`, c.password !== undefined && "the password"]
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
          value="Name, password"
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
            helper={b.note}
            checked={main.bands[b.key] ?? false}
            disabled={locked || main.bands[b.key] === null || b.note !== undefined}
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

// The M4's Deco app has no Wi-Fi Schedule screen, and only a disabled write-back has run on the
// M4 (2026-12-09), so the gate refuses the write: the row shows the schedule and says why.
const SCHEDULE_NOTE =
  "A panel extra: the Deco app has no Wi-Fi Schedule on the M4. Changing it is not available yet: it is not verified on the M4. Router time zone.";

function Schedule(p: { view: WifiView }) {
  const { schedule } = p.view;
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
          onClick={() => {}}
          disabled
        />
      </Card>
      <p className="px-1 text-[13px] text-ink-muted">{SCHEDULE_NOTE}</p>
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
            <Schedule view={view} />
          </>
        ) : (
          <Unavailable error={wifi.error} />
        )}
      </div>
    </div>
  );
}
