import { ipv6AutoRevertNote } from "@shared/cadence";
import { UNSUPPORTED_HINT } from "@shared/schemas/hints";
import { zodResolver } from "@hookform/resolvers/zod";
import {
  ASSIGNED_LABELS,
  ASSIGNED_TYPES,
  DIAL_TYPES,
  DIAL_TYPE_LABELS,
  GET_ADDR_LABELS,
  GET_ADDR_TYPES,
  IPV6_BRIDGE_WARNING,
  IPV6_CONFIRM,
  IPV6_OFF_NOTE,
  IPV6_ON_WARNING,
  IPV6_OWN_ACCOUNT_WARNING,
  VERIFIED_ASSIGNED_TYPES,
  VERIFIED_DIAL_TYPES,
  VERIFIED_GET_ADDR_TYPES,
  ipv6SettingsSchema,
  sendsOwnLogin,
  settingsSummary,
  untestedChange,
  type Ipv6Settings,
  type Ipv6View,
} from "@shared/schemas/ipv6";
import { FlaskConical, TriangleAlert } from "lucide-react";
import { useMemo, useState } from "react";
import { Controller, useForm } from "react-hook-form";
import { toast } from "sonner";
import { TypedConfirmDialog } from "@/components/TypedConfirmDialog";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { WritesOffNote } from "@/components/WritesOffNote";
import { useUnsavedGuard } from "@/hooks/useUnsavedGuard";
import { toastFirstFieldError } from "@/lib/forms";
import { OptionPicker, type Option } from "./OptionPicker";
import { Card, ChoiceRow, SectionLabel, SwitchRow } from "./rows";

type PickerKey = "connectionType" | "getAddrType" | "assignedType" | "dns";

// Options below m4-verified are offered (amendment 2026-12-20) and say so; sending one
// needs the confirm dialog's "Send untested settings" box.
const UNTESTED_HINT = "Untested on your Deco";
const untested = (verified: boolean) => (verified ? undefined : UNTESTED_HINT);

const DNS_OPTIONS: Option<"auto" | "manual">[] = [
  { value: "auto", label: "Auto" },
  { value: "manual", label: "Manual", hint: UNTESTED_HINT },
];

type ViewSettings = NonNullable<Ipv6View["settings"]>;

export function SettingsForm(p: {
  view: Ipv6View & { settings: ViewSettings };
  // DECO_WRITES includes ipv6; otherwise the form is read-only.
  writesOn: boolean;
  pending: boolean;
  // `confirm` is what the user typed in the confirmation dialog; `acceptUnverified` is set
  // when the change has untested settings and the user ticked the box.
  onSave: (settings: Ipv6Settings, confirm: string, acceptUnverified: boolean) => void;
}) {
  // Same value, same object: a poll that changes only readAt must not reset the form.
  // The password is never served: the field starts empty.
  const key = JSON.stringify(p.view.settings);
  const values = useMemo<Ipv6Settings>(() => ({ ...p.view.settings, password: "" }), [key]); // eslint-disable-line react-hooks/exhaustive-deps
  const f = useForm<Ipv6Settings>({
    resolver: zodResolver(ipv6SettingsSchema),
    values,
    resetOptions: { keepDirtyValues: true },
  });
  const [picker, setPicker] = useState<PickerKey | null>(null);
  const [toConfirm, setToConfirm] = useState<Ipv6Settings | null>(null);
  const [accepted, setAccepted] = useState(false);
  const closeConfirm = () => {
    setToConfirm(null);
    setAccepted(false);
  };
  // The Deco already runs PPPoE with its own account: the account is kept as it is (its
  // password is never read, so a change to it could not be undone).
  const ownAccountNow =
    p.view.enabled &&
    p.view.settings.connectionType === "pppoev6" &&
    !p.view.settings.syncIpv4Account;
  const review = (v: Ipv6Settings) => {
    if (
      v.enabled &&
      v.connectionType === "pppoev6" &&
      !v.syncIpv4Account &&
      !ownAccountNow &&
      v.password === ""
    ) {
      f.setError("password", { message: "Enter the PPPoE Password" });
      toast.error("Enter the PPPoE Password");
      return;
    }
    setToConfirm(v);
  };
  const untestedNames = toConfirm
    ? untestedChange(toConfirm, p.view.enabled ? p.view.settings : null)
    : [];
  const w = f.watch();
  const unsaved = useUnsavedGuard(w, values, f.formState.isDirty);
  // Turning IPv6 on from off: offer what it last ran with, or make the user pick.
  // Turning it back off while the Deco is still off drops the edits.
  const toggle = (on: boolean) => {
    if (p.view.enabled) {
      f.setValue("enabled", on, { shouldDirty: true });
    } else if (!on) {
      f.reset();
    } else if (p.view.seed) {
      for (const [k, v] of Object.entries({ ...p.view.seed, password: "" })) {
        f.setValue(k as keyof Ipv6Settings, v as never, { shouldDirty: true });
      }
    } else {
      f.setValue("enabled", true, { shouldDirty: true });
      f.setValue("connectionType", undefined as never, { shouldDirty: true });
    }
  };
  const locked = !p.writesOn;
  const hasDns = w.enabled && w.connectionType !== "bridge";

  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={f.handleSubmit(review, toastFirstFieldError)}
      noValidate
    >
      <SectionLabel>Internet Settings</SectionLabel>
      <WritesOffNote area="ipv6" show={locked} />
      <Card>
        <Controller
          control={f.control}
          name="enabled"
          render={({ field }) => (
            <SwitchRow label="IPv6" checked={field.value} onChange={toggle} disabled={locked} />
          )}
        />
      </Card>
      {w.enabled && (
        <>
          <Card>
            <ChoiceRow
              label="Internet Connection Type"
              value={w.connectionType ? DIAL_TYPE_LABELS[w.connectionType] : "Choose a type"}
              disabled={locked}
              onClick={() => setPicker("connectionType")}
            />
            {w.connectionType === "pppoev6" && (
              <Controller
                control={f.control}
                name="syncIpv4Account"
                render={({ field }) => (
                  <SwitchRow
                    label="Sync IPv4 Account"
                    helper={
                      field.value
                        ? "Uses your IPv4 PPPoE account."
                        : "Its own PPPoE account. Untested on your Deco."
                    }
                    checked={field.value}
                    onChange={field.onChange}
                    disabled={locked}
                  />
                )}
              />
            )}
            {w.connectionType === "pppoev6" && !w.syncIpv4Account && (
              <FieldGroup className="gap-3 px-4 py-3">
                <Field>
                  <FieldLabel htmlFor="pppoe6-username">Username</FieldLabel>
                  <Input
                    id="pppoe6-username"
                    className="h-11"
                    autoComplete="off"
                    autoCapitalize="off"
                    spellCheck={false}
                    disabled={locked || ownAccountNow}
                    {...f.register("username")}
                  />
                </Field>
                <Field>
                  <FieldLabel htmlFor="pppoe6-password">Password</FieldLabel>
                  <Input
                    id="pppoe6-password"
                    type="password"
                    className="h-11"
                    autoComplete="new-password"
                    disabled={locked || ownAccountNow}
                    placeholder={ownAccountNow ? "Unchanged" : undefined}
                    {...f.register("password")}
                  />
                  {ownAccountNow && (
                    <FieldDescription>
                      The Deco never shows this password, so the panel could not put it back if a
                      change failed. To change the account, turn IPv6 off first, or use the Deco
                      app.
                    </FieldDescription>
                  )}
                </Field>
              </FieldGroup>
            )}
          </Card>
          {(w.connectionType === "dynamic_ipv6" || w.connectionType === "pppoev6") && (
            <Card>
              <ChoiceRow
                label="Get IPv6 Address"
                value={GET_ADDR_LABELS[w.getAddrType]}
                disabled={locked}
                onClick={() => setPicker("getAddrType")}
              />
              <Controller
                control={f.control}
                name="prefixDelegation"
                render={({ field }) => (
                  <SwitchRow
                    label="Prefix Delegation"
                    helper={field.value ? undefined : UNTESTED_HINT}
                    checked={field.value}
                    onChange={field.onChange}
                    disabled={locked}
                  />
                )}
              />
            </Card>
          )}
          {hasDns && w.connectionType && (
            <Card>
              <ChoiceRow
                label="DNS Address"
                value={w.autoDns ? "Auto" : "Manual"}
                disabled={locked}
                onClick={() => setPicker("dns")}
              />
              {!w.autoDns && (
                <FieldGroup className="gap-3 px-4 py-3">
                  <Field>
                    <FieldLabel htmlFor="dns1">Primary DNS</FieldLabel>
                    <Input
                      id="dns1"
                      className="h-11"
                      autoComplete="off"
                      spellCheck={false}
                      disabled={locked}
                      placeholder="2001:db8::53"
                      {...f.register("dns1")}
                    />
                  </Field>
                  <Field>
                    <FieldLabel htmlFor="dns2">Secondary DNS (optional)</FieldLabel>
                    <Input
                      id="dns2"
                      className="h-11"
                      autoComplete="off"
                      spellCheck={false}
                      disabled={locked}
                      {...f.register("dns2")}
                    />
                  </Field>
                </FieldGroup>
              )}
            </Card>
          )}
          {w.connectionType && w.connectionType !== "bridge" && (
            <Card>
              <ChoiceRow
                label="Assigned Type"
                value={ASSIGNED_LABELS[w.assignedType]}
                disabled={locked}
                onClick={() => setPicker("assignedType")}
              />
            </Card>
          )}
        </>
      )}
      <Button
        type="submit"
        size="pill"
        className="w-full disabled:bg-surface-2 disabled:text-ink-muted disabled:opacity-100"
        disabled={locked || !f.formState.isDirty || p.pending}
      >
        Save
      </Button>

      <OptionPicker
        open={picker === "connectionType"}
        onOpenChange={(o) => !o && setPicker(null)}
        title="Internet Connection Type"
        value={w.connectionType as string}
        options={[
          ...DIAL_TYPES.map((t) => ({
            value: t as string,
            label: DIAL_TYPE_LABELS[t],
            hint: untested(VERIFIED_DIAL_TYPES.includes(t)),
          })),
          // The Deco app offers no Static IP type for IPv6, so there is no body to send.
          { value: "static_ipv6", label: "Static IP", disabled: true, hint: UNSUPPORTED_HINT },
        ]}
        onSelect={(v) => {
          if ((DIAL_TYPES as readonly string[]).includes(v)) {
            f.setValue("connectionType", v as Ipv6Settings["connectionType"], {
              shouldDirty: true,
            });
          }
        }}
      />
      <OptionPicker
        open={picker === "getAddrType"}
        onOpenChange={(o) => !o && setPicker(null)}
        title="Get IPv6 Address"
        value={w.getAddrType}
        options={GET_ADDR_TYPES.map((t) => ({
          value: t,
          label: GET_ADDR_LABELS[t],
          hint: untested(VERIFIED_GET_ADDR_TYPES.includes(t)),
        }))}
        onSelect={(v) => f.setValue("getAddrType", v, { shouldDirty: true })}
      />
      <OptionPicker
        open={picker === "assignedType"}
        onOpenChange={(o) => !o && setPicker(null)}
        title="Assigned Type"
        value={w.assignedType}
        options={ASSIGNED_TYPES.map((t) => ({
          value: t,
          label: ASSIGNED_LABELS[t],
          hint: untested(VERIFIED_ASSIGNED_TYPES.includes(t)),
        }))}
        onSelect={(v) => f.setValue("assignedType", v, { shouldDirty: true })}
      />
      <OptionPicker
        open={picker === "dns"}
        onOpenChange={(o) => !o && setPicker(null)}
        title="DNS Address"
        value={w.autoDns ? "auto" : "manual"}
        options={DNS_OPTIONS}
        onSelect={(v) => f.setValue("autoDns", v === "auto", { shouldDirty: true })}
      />

      <TypedConfirmDialog
        open={toConfirm !== null}
        onOpenChange={(o) => !o && closeConfirm()}
        title="Change the IPv6 settings?"
        description={
          <div className="flex flex-col gap-3">
            <p>
              The Deco re-applies IPv6, which can drop the internet connection for a few seconds,
              and may re-dial a PPPoE line. Stay on Ethernet and keep the Deco app ready on a phone
              in case you need to set it back. It may be sent as two requests.{" "}
              {/* A body that carries wan.user_info gets the generic windows (as the server). */}
              {ipv6AutoRevertNote(
                !!toConfirm &&
                  sendsOwnLogin(
                    toConfirm,
                    ownAccountNow ? { username: p.view.settings.username } : null,
                  ),
              )}
            </p>
            {toConfirm?.enabled && !p.view.enabled && (
              <Alert variant="destructive" data-testid="ipv6-on-warning">
                <TriangleAlert />
                <AlertDescription>{IPV6_ON_WARNING}</AlertDescription>
              </Alert>
            )}
            {toConfirm && !toConfirm.enabled && p.view.enabled && (
              <p data-testid="ipv6-off-note">{IPV6_OFF_NOTE}</p>
            )}
            {toConfirm?.enabled && toConfirm.connectionType === "bridge" && (
              <Alert variant="destructive" data-testid="ipv6-bridge-warning">
                <TriangleAlert />
                <AlertDescription>{IPV6_BRIDGE_WARNING}</AlertDescription>
              </Alert>
            )}
            {toConfirm?.enabled &&
              toConfirm.connectionType === "pppoev6" &&
              !toConfirm.syncIpv4Account && (
                <Alert variant="destructive" data-testid="ipv6-own-account-warning">
                  <TriangleAlert />
                  <AlertDescription>{IPV6_OWN_ACCOUNT_WARNING}</AlertDescription>
                </Alert>
              )}
            {untestedNames.length > 0 && (
              <Alert data-testid="ipv6-untested">
                <FlaskConical />
                <AlertTitle>Untested on your Deco: {untestedNames.join("; ")}</AlertTitle>
                <AlertDescription>
                  These settings have never been sent to this Deco. The panel checks the internet
                  afterwards and turns them back if it fails, but an unknown setting may still need
                  the Deco app to fix.
                </AlertDescription>
              </Alert>
            )}
            {untestedNames.length > 0 && (
              <Field orientation="horizontal">
                <Checkbox
                  id="ipv6-accept-untested"
                  checked={accepted}
                  onCheckedChange={(c) => setAccepted(c === true)}
                />
                <FieldLabel htmlFor="ipv6-accept-untested" className="min-h-11 items-center">
                  Send untested settings
                </FieldLabel>
              </Field>
            )}
            <dl
              className="divide-y divide-line rounded-xl bg-surface-2 px-3"
              aria-label="To be sent"
            >
              {toConfirm &&
                settingsSummary(toConfirm).map((r) => (
                  <div key={r.label} className="flex justify-between gap-3 py-2 text-sm">
                    <dt className="text-ink-muted">{r.label}</dt>
                    <dd className="min-w-0 text-right font-medium break-all">{r.value}</dd>
                  </div>
                ))}
            </dl>
          </div>
        }
        expected={IPV6_CONFIRM}
        confirmLabel="Apply"
        pending={p.pending}
        blocked={untestedNames.length > 0 && !accepted}
        onConfirm={(typed) => {
          if (toConfirm) {
            unsaved.markSent();
            p.onSave(toConfirm, typed, untestedNames.length > 0 && accepted);
          }
          closeConfirm();
        }}
      />
      {unsaved.prompt}
    </form>
  );
}
