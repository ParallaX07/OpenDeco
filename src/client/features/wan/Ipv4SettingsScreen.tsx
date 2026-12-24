import { zodResolver } from "@hookform/resolvers/zod";
import {
  IPV4_CONFIRM,
  IPV4_TYPE_LABELS,
  ipv4Summary,
  ipv4SettingsSchema,
  type Ipv4Settings,
  type Ipv4View,
} from "@shared/schemas/ipv4";
import { wanAutoRevertNote } from "@shared/cadence";
import { useMemo, useState } from "react";
import { useForm } from "react-hook-form";
import { Freshness } from "@/components/Freshness";
import { SubPageBar } from "@/components/PageHeader";
import { Unavailable } from "@/components/shell/Unavailable";
import { TypedConfirmDialog } from "@/components/TypedConfirmDialog";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { WritesOffNote } from "@/components/WritesOffNote";
import { OptionPicker } from "@/features/ipv6/OptionPicker";
import { Card, ChoiceRow, InfoRow } from "@/features/ipv6/rows";
import { useStatus } from "@/hooks/useStatus";
import { useUnsavedGuard } from "@/hooks/useUnsavedGuard";
import { toastFirstFieldError } from "@/lib/forms";
import { useIpv4, useSaveIpv4 } from "./useWan";
import { ViewOnlyNote } from "./ViewOnlyNote";

const text = (id: string, label: string, locked: boolean, props: object) => (
  <Field>
    <FieldLabel htmlFor={id}>{label}</FieldLabel>
    <Input
      id={id}
      className="h-11"
      autoComplete="off"
      spellCheck={false}
      disabled={locked}
      {...props}
    />
  </Field>
);

function Form({
  view,
  writesOn,
  initial,
}: {
  view: Ipv4View;
  writesOn: boolean;
  initial: Omit<Ipv4Settings, "password">;
}) {
  const save = useSaveIpv4(view);
  const key = JSON.stringify(initial);
  const values = useMemo(() => ({ ...initial, password: "" }), [key]); // eslint-disable-line react-hooks/exhaustive-deps
  const f = useForm<Ipv4Settings>({
    resolver: zodResolver(ipv4SettingsSchema),
    values,
    resetOptions: { keepDirtyValues: true },
  });
  const [picker, setPicker] = useState(false);
  const [toConfirm, setToConfirm] = useState<Ipv4Settings | null>(null);
  const w = f.watch();
  const locked = !writesOn;
  const t = w.connectionType;
  const unsaved = useUnsavedGuard(w, values, f.formState.isDirty);
  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={f.handleSubmit((v) => setToConfirm(v), toastFirstFieldError)}
      noValidate
    >
      <WritesOffNote area="wan" show={locked} />
      {!locked && !view.writable.settings.ok && (
        <Alert className="rounded-xl border-0 bg-surface-2">
          <AlertDescription>
            {view.writable.settings.reason}. The panel will refuse these changes.
          </AlertDescription>
        </Alert>
      )}
      {/* View only in this panel for good: still sent back as read with what is saved. */}
      <Card>
        <InfoRow label="Internet Connection Type" value={IPV4_TYPE_LABELS[t] ?? t} />
        {t === "pppoe" && (
          <>
            <InfoRow label="Username" value={w.username || null} />
            {/* The Deco's read has no password, so nothing is claimed about it. */}
            <InfoRow label="Password" value="Not shown" />
            {view.pppoeService && (
              <>
                <InfoRow
                  label="Service Name"
                  value={(view.pppoeService.enabled && view.pppoeService.serviceName) || null}
                />
                <InfoRow
                  label="Access Concentrator Name"
                  value={(view.pppoeService.enabled && view.pppoeService.concentratorName) || null}
                />
              </>
            )}
          </>
        )}
        <InfoRow label="MTU Size" value={String(w.mtu)} />
      </Card>
      <ViewOnlyNote>View only. Change these in the Deco app.</ViewOnlyNote>
      {t === "static_ip" && (
        <FieldGroup className="gap-3 rounded-2xl bg-surface px-4 py-3">
          {text("ip", "IP Address", locked, { inputMode: "decimal", ...f.register("ip") })}
          {text("mask", "Subnet Mask", locked, f.register("mask"))}
          {text("gateway", "Default Gateway", locked, f.register("gateway"))}
        </FieldGroup>
      )}
      <Card>
        {t !== "static_ip" && (
          <ChoiceRow
            label="DNS Address"
            value={w.autoDns ? "Auto" : "Manual"}
            disabled={locked}
            onClick={() => setPicker(true)}
          />
        )}
        {(t === "static_ip" || !w.autoDns) && (
          <FieldGroup className="gap-3 px-4 py-3">
            {text("dns1", "Primary DNS", locked, f.register("dns1"))}
            {text("dns2", "Secondary DNS (optional)", locked, f.register("dns2"))}
          </FieldGroup>
        )}
      </Card>
      <Button
        type="submit"
        size="pill"
        className="w-full disabled:bg-surface-2 disabled:text-ink-muted disabled:opacity-100"
        disabled={locked || !f.formState.isDirty || save.isPending}
      >
        Save
      </Button>
      <OptionPicker
        open={picker}
        onOpenChange={setPicker}
        title="DNS Address"
        value={w.autoDns ? "auto" : "manual"}
        options={[
          { value: "auto", label: "Auto" },
          { value: "manual", label: "Manual" },
        ]}
        onSelect={(v) => f.setValue("autoDns", v === "auto", { shouldDirty: true })}
      />
      <TypedConfirmDialog
        open={toConfirm !== null}
        onOpenChange={(o) => !o && setToConfirm(null)}
        title="Change the IPv4 settings?"
        description={
          <div className="flex flex-col gap-3">
            <p>
              The Deco re-applies its WAN settings, which can drop the internet connection. Stay on
              Ethernet and keep the Deco app ready on a phone.{" "}
              {wanAutoRevertNote(view.status.connectionType === "pppoe")}
            </p>
            {view.ipv6FollowsAccount && (
              <p data-testid="ipv6-follows">
                IPv6 shares this PPPoE account (Sync IPv4 Account is on), so the change also
                re-dials the IPv6 connection.
              </p>
            )}
            <dl
              className="divide-y divide-line rounded-xl bg-surface-2 px-3"
              aria-label="To be sent"
            >
              {toConfirm &&
                ipv4Summary(toConfirm).map((r) => (
                  <div key={r.label} className="flex justify-between gap-3 py-2 text-sm">
                    <dt className="text-ink-muted">{r.label}</dt>
                    <dd className="min-w-0 text-right font-medium break-all">{r.value}</dd>
                  </div>
                ))}
            </dl>
          </div>
        }
        expected={IPV4_CONFIRM}
        confirmLabel="Apply"
        pending={save.isPending}
        onConfirm={(confirm) => {
          if (toConfirm) {
            unsaved.markSent();
            save.mutate({ kind: "settings", settings: toConfirm, confirm });
          }
          setToConfirm(null);
        }}
      />
      {unsaved.prompt}
    </form>
  );
}

export function Ipv4SettingsScreen() {
  const { data: status } = useStatus();
  const writesOn = status?.writes.includes("wan") ?? false;
  const q = useIpv4();
  const view = q.data;
  return (
    <div className="max-w-160">
      <SubPageBar title="Internet Settings" backTo="/more/internet-ipv4" />
      <Freshness
        readAt={view?.readAt}
        stale={view?.stale || q.isError}
        refreshing={view?.refreshing && !q.isError}
      />
      <div className="flex flex-col gap-3">
        {q.isPending ? (
          <Skeleton className="h-40 w-full rounded-2xl" />
        ) : view ? (
          view.settings ? (
            <Form view={view} writesOn={writesOn} initial={view.settings} />
          ) : (
            <p className="px-1 text-sm text-ink-muted">{view.settingsNote}</p>
          )
        ) : (
          <Unavailable error={q.error} />
        )}
      </div>
    </div>
  );
}
