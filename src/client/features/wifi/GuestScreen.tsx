import { zodResolver } from "@hookform/resolvers/zod";
import { queryKeys } from "@shared/query-keys";
import {
  GUEST_DURATIONS,
  GUEST_SECURITIES,
  passwordSchema,
  ssidSchema,
  type WifiView,
} from "@shared/schemas/wifi";
import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Controller, useForm } from "react-hook-form";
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
import { DURATION_LABELS, SECURITY_LABELS } from "@/lib/wifi";
import { Card, InfoRow, SectionLabel, SwitchRow } from "../ipv6/rows";
import { GuestExtras } from "./GuestExtras";
import { EditPanel, PasswordRow, Segmented } from "./parts";
import { useJobActive, useSaveGuest, useWifi, useWifiPasswords, type GuestChange } from "./useWifi";

const formSchema = z
  .object({
    ssid: ssidSchema,
    // Blank keeps the current password (required when going from open to WPA2).
    password: passwordSchema.or(z.literal("")),
    security: z.enum(GUEST_SECURITIES),
    durationSeconds: z.number(),
    hadPassword: z.boolean(),
  })
  .refine((v) => v.security === "none" || v.password !== "" || v.hadPassword, {
    message: "Enter a password",
    path: ["password"],
  });
type FormValues = z.infer<typeof formSchema>;

function remaining(seconds: number | null): string | null {
  if (seconds === null || seconds <= 0) return null;
  const h = Math.floor(seconds / 3600);
  const m = Math.ceil((seconds % 3600) / 60);
  return h > 0 ? `${h} h ${m} min left` : `${m} min left`;
}

function GuestForm(p: { guest: WifiView["guest"]; onSubmit: (c: GuestChange) => void }) {
  const g = p.guest;
  const f = useForm<FormValues>({
    resolver: zodResolver(formSchema),
    defaultValues: {
      ssid: g.ssid ?? "",
      password: "",
      security: (g.security as FormValues["security"]) ?? "wpa2",
      durationSeconds: g.durationSeconds ?? -1,
      hadPassword: g.hasPassword,
    },
  });
  const security = f.watch("security");
  return (
    <form
      noValidate
      onSubmit={f.handleSubmit((v) => {
        const c: GuestChange = {};
        if (v.ssid !== g.ssid) c.ssid = v.ssid;
        if (v.security !== g.security) c.security = v.security;
        if (v.security !== "none" && v.password) c.password = v.password;
        if (v.durationSeconds !== g.durationSeconds) c.durationSeconds = v.durationSeconds;
        if (Object.keys(c).length === 0) return void toast.error("Nothing to change");
        p.onSubmit(c);
      }, toastFirstFieldError)}
    >
      <FieldGroup className="gap-3">
        <Field>
          <FieldLabel htmlFor="guest-ssid">Network Name (SSID)</FieldLabel>
          <Input
            id="guest-ssid"
            className="h-11"
            autoComplete="off"
            spellCheck={false}
            {...f.register("ssid")}
          />
        </Field>
        <Field>
          <FieldLabel>Security</FieldLabel>
          <Controller
            control={f.control}
            name="security"
            render={({ field }) => (
              <Segmented
                label="Security"
                value={field.value}
                onChange={field.onChange}
                options={GUEST_SECURITIES.map((s) => ({ value: s, label: SECURITY_LABELS[s] }))}
              />
            )}
          />
        </Field>
        {security !== "none" && (
          <Field>
            <FieldLabel htmlFor="guest-password">Password</FieldLabel>
            <Input
              id="guest-password"
              className="h-11"
              autoComplete="off"
              spellCheck={false}
              placeholder={g.hasPassword ? "Leave blank to keep the current one" : ""}
              {...f.register("password")}
            />
          </Field>
        )}
        <Field>
          <FieldLabel>Duration</FieldLabel>
          <Controller
            control={f.control}
            name="durationSeconds"
            render={({ field }) => (
              <Segmented
                label="Duration"
                value={field.value}
                onChange={field.onChange}
                options={GUEST_DURATIONS.map((d) => ({ value: d, label: DURATION_LABELS[d] }))}
              />
            )}
          />
        </Field>
        <Button type="submit" size="pill" className="w-full">
          Save
        </Button>
      </FieldGroup>
    </form>
  );
}

function GuestBody(p: { view: WifiView; writesOn: boolean }) {
  const g = p.view.guest;
  const save = useSaveGuest();
  const qc = useQueryClient();
  const busy = useJobActive();
  const [shown, setShown] = useState(false);
  const pw = useWifiPasswords(shown);
  const [editing, setEditing] = useState(false);
  const locked = !p.writesOn || busy || save.isPending;
  const left = g.enabled ? remaining(g.remainingSeconds) : null;
  return (
    <>
      <WritesOffNote area="wifi" show={!p.writesOn} />
      <Card>
        <SwitchRow
          label="Guest Network"
          helper={g.enabled === null ? "Not reported by this Deco." : (left ?? undefined)}
          checked={g.enabled ?? false}
          disabled={locked || g.enabled === null}
          onChange={(enabled) => save.mutate({ enabled })}
        />
      </Card>
      <SectionLabel>Settings</SectionLabel>
      <Card>
        <InfoRow label="Network Name (SSID)" value={g.ssid} />
        <PasswordRow
          hasPassword={g.hasPassword}
          shown={shown}
          onToggle={() => {
            if (shown) qc.removeQueries({ queryKey: queryKeys.wifiPasswords });
            setShown(!shown);
          }}
          value={pw.data?.guest}
          loading={pw.isPending}
        />
        <InfoRow
          label="Security"
          value={g.security ? (SECURITY_LABELS[g.security] ?? g.security) : null}
        />
        <InfoRow
          label="Duration"
          value={g.durationSeconds === null ? null : (DURATION_LABELS[g.durationSeconds] ?? null)}
        />
      </Card>
      <Button
        size="pill"
        variant="secondary"
        className="w-full"
        disabled={locked}
        onClick={() => setEditing(true)}
      >
        Edit
      </Button>
      <GuestExtras view={p.view} locked={locked} />
      <EditPanel open={editing} onOpenChange={setEditing} title="Guest Network">
        <GuestForm
          guest={g}
          onSubmit={(c) => {
            setEditing(false);
            save.mutate(c);
          }}
        />
      </EditPanel>
    </>
  );
}

export function GuestScreen() {
  const wifi = useWifi();
  const writesOn = useWritesOn("wifi");
  return (
    <div className="max-w-160">
      <SubPageBar title="Guest Network" />
      <Freshness
        readAt={wifi.data?.readAt}
        stale={wifi.data?.stale || wifi.isError}
        refreshing={wifi.data?.refreshing && !wifi.isError}
      />
      <div className="flex flex-col gap-3">
        {wifi.isPending ? (
          <div className="flex flex-col gap-3" aria-busy="true">
            <Skeleton className="h-16 w-full rounded-2xl" />
            <Skeleton className="h-52 w-full rounded-2xl" />
          </div>
        ) : wifi.data ? (
          <GuestBody view={wifi.data} writesOn={writesOn} />
        ) : (
          <Unavailable error={wifi.error} />
        )}
      </div>
    </div>
  );
}
