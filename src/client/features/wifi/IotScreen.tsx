import { zodResolver } from "@hookform/resolvers/zod";
import { queryKeys } from "@shared/query-keys";
import {
  IOT_BANDS_REASON,
  IOT_ON_REASON,
  IOT_SETUP_REASON,
  iotRequestSchema,
  type WifiView,
} from "@shared/schemas/wifi";
import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useForm } from "react-hook-form";
import { toast } from "sonner";
import type { z } from "zod";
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
import { SECURITY_LABELS } from "@/lib/wifi";
import { Card, InfoRow, SectionLabel, SwitchRow } from "../ipv6/rows";
import { NotVerified } from "./NotVerified";
import { EditPanel, PasswordRow } from "./parts";
import { useJobActive, useSaveIot, useWifi, useWifiPasswords } from "./useWifi";

type Iot = NonNullable<WifiView["iot"]>;
type Values = z.infer<typeof iotRequestSchema>;

function IotForm(p: { iot: Iot; onSubmit: (v: Values) => void }) {
  const f = useForm<Values>({
    resolver: zodResolver(iotRequestSchema),
    defaultValues: { ssid: p.iot.ssid },
  });
  return (
    <form
      noValidate
      onSubmit={f.handleSubmit((v) => {
        const req: Values = {};
        if (v.ssid !== p.iot.ssid) req.ssid = v.ssid;
        if (v.password) req.password = v.password;
        if (Object.keys(req).length === 0) return void toast.error("Nothing to change");
        p.onSubmit(req);
      }, toastFirstFieldError)}
    >
      <FieldGroup className="gap-3">
        <Field>
          <FieldLabel htmlFor="iot-ssid">Network Name (SSID)</FieldLabel>
          <Input
            id="iot-ssid"
            className="h-11"
            autoComplete="off"
            spellCheck={false}
            {...f.register("ssid")}
          />
        </Field>
        <Field>
          <FieldLabel htmlFor="iot-password">Password</FieldLabel>
          <Input
            id="iot-password"
            className="h-11"
            autoComplete="off"
            spellCheck={false}
            placeholder={p.iot.hasPassword ? "Leave blank to keep the current one" : ""}
            {...f.register("password", { setValueAs: (v: string) => v || undefined })}
          />
        </Field>
        <Button type="submit" size="pill" className="w-full">
          Save
        </Button>
      </FieldGroup>
    </form>
  );
}

function IotBody(p: { view: WifiView; iot: Iot; writesOn: boolean }) {
  const { iot } = p;
  const save = useSaveIot();
  const qc = useQueryClient();
  const busy = useJobActive();
  const [shown, setShown] = useState(false);
  const pw = useWifiPasswords(shown);
  const [editing, setEditing] = useState(false);
  const untried = !iot.asTried ? IOT_SETUP_REASON : iot.bandsDiffer ? IOT_BANDS_REASON : null;
  const locked = !p.writesOn || busy || save.isPending || !p.view.verified.iot || untried !== null;
  // As the gate: name and password are only changed while it is off.
  const reason = untried ?? (iot.enabled ? IOT_ON_REASON : null);
  const bands = [iot.bands.band2_4 && "2.4 GHz", iot.bands.band5_1 && "5 GHz"].filter(Boolean);
  return (
    <>
      <WritesOffNote area="wifi" show={!p.writesOn} />
      <Card>
        <SwitchRow
          label="IoT Network"
          helper={bands.length ? `On: ${bands.join(" and ")}` : "Turns on for 2.4 GHz only."}
          checked={iot.enabled}
          disabled={locked}
          onChange={(enabled) => save.mutate({ enabled })}
        />
      </Card>
      <NotVerified show={!p.view.verified.iot} />
      {p.view.verified.iot && reason && (
        <p className="px-1 text-[13px] text-ink-muted">{reason}.</p>
      )}
      <SectionLabel>Settings</SectionLabel>
      <Card>
        <InfoRow label="Network Name (SSID)" value={iot.ssid} />
        <PasswordRow
          hasPassword={iot.hasPassword}
          shown={shown}
          onToggle={() => {
            if (shown) qc.removeQueries({ queryKey: queryKeys.wifiPasswords });
            setShown(!shown);
          }}
          value={pw.data?.iot}
          loading={pw.isPending}
        />
        <InfoRow label="Security" value={SECURITY_LABELS[iot.security] ?? iot.security} />
      </Card>
      <Button
        size="pill"
        variant="secondary"
        className="w-full"
        disabled={locked || iot.enabled}
        onClick={() => setEditing(true)}
      >
        Edit
      </Button>
      <EditPanel open={editing} onOpenChange={setEditing} title="IoT Network">
        <IotForm
          iot={iot}
          onSubmit={(v) => {
            setEditing(false);
            save.mutate(v);
          }}
        />
      </EditPanel>
    </>
  );
}

export function IotScreen() {
  const wifi = useWifi();
  const writesOn = useWritesOn("wifi");
  const view = wifi.data;
  return (
    <div className="max-w-160">
      <SubPageBar title="IoT Network" />
      <Freshness
        readAt={view?.readAt}
        stale={view?.stale || wifi.isError}
        refreshing={view?.refreshing && !wifi.isError}
      />
      <div className="flex flex-col gap-3">
        {wifi.isPending ? (
          <div className="flex flex-col gap-3" aria-busy="true">
            <Skeleton className="h-16 w-full rounded-2xl" />
            <Skeleton className="h-40 w-full rounded-2xl" />
          </div>
        ) : view?.iot ? (
          <IotBody view={view} iot={view.iot} writesOn={writesOn} />
        ) : view ? (
          <p className="px-1 text-sm text-ink-muted">Not reported by this Deco.</p>
        ) : (
          <Unavailable error={wifi.error} />
        )}
      </div>
    </div>
  );
}
