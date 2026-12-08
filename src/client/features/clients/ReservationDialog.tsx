import { zodResolver } from "@hookform/resolvers/zod";
import {
  reservationFormSchema,
  type ClientView,
  type ReservationForm,
} from "@shared/schemas/clients";
import { useState } from "react";
import { useForm } from "react-hook-form";
import { Button } from "@/components/ui/button";
import { DialogFooter } from "@/components/ui/dialog";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { toastFirstFieldError } from "@/lib/forms";
import { FormDialog } from "./dialogs";

export type ReservationTarget =
  // `fixed`: the MAC is set (a client's own screen); else pick or type one.
  | { kind: "add"; fixed?: { mac: string; name: string; ip: string | null } }
  | { kind: "edit"; mac: string; name: string; ip: string };

const CUSTOM = "";

function ReservationFormBody(p: {
  target: ReservationTarget;
  // Clients that can still get a reservation (add, no fixed MAC).
  choices: readonly ClientView[];
  lan: { ip: string; mask: string } | null;
  pending: boolean;
  onSubmit: (v: ReservationForm) => void;
}) {
  const t = p.target;
  const fixedMac = t.kind === "edit" ? t.mac : t.fixed?.mac;
  const [pick, setPick] = useState(CUSTOM);
  const f = useForm<ReservationForm>({
    resolver: zodResolver(reservationFormSchema),
    defaultValues: {
      mac: fixedMac ?? "",
      ip: t.kind === "edit" ? t.ip : (t.fixed?.ip ?? ""),
    },
  });
  const custom = fixedMac === undefined && pick === CUSTOM;
  return (
    <form onSubmit={f.handleSubmit(p.onSubmit, toastFirstFieldError)} noValidate>
      <FieldGroup className="gap-3">
        {fixedMac !== undefined ? (
          <p className="text-sm">
            <span className="text-ink-muted">Device: </span>
            {t.kind === "edit" ? t.name : t.fixed?.name}
          </p>
        ) : (
          <Field>
            <FieldLabel htmlFor="res-client">Device</FieldLabel>
            <NativeSelect
              id="res-client"
              className="w-full [&_select]:h-11"
              value={pick}
              onChange={(e) => {
                const mac = e.target.value;
                setPick(mac);
                f.setValue("mac", mac);
                const c = p.choices.find((x) => x.mac === mac);
                if (c?.ip) f.setValue("ip", c.ip);
              }}
            >
              <NativeSelectOption value={CUSTOM}>Custom MAC address</NativeSelectOption>
              {p.choices.map((c) => (
                <NativeSelectOption key={c.mac} value={c.mac}>
                  {c.name}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          </Field>
        )}
        {custom ? (
          <Field>
            <FieldLabel htmlFor="res-mac">MAC address</FieldLabel>
            <Input
              id="res-mac"
              className="h-11"
              autoComplete="off"
              autoCapitalize="off"
              spellCheck={false}
              placeholder="AA:BB:CC:DD:EE:FF"
              {...f.register("mac")}
            />
          </Field>
        ) : null}
        <Field>
          <FieldLabel htmlFor="res-ip">Reserved IP address</FieldLabel>
          <Input
            id="res-ip"
            className="h-11"
            inputMode="decimal"
            autoComplete="off"
            spellCheck={false}
            placeholder="192.168.68.50"
            {...f.register("ip")}
          />
        </Field>
        <p className="min-h-5 text-[13px] text-ink-muted">
          {p.lan ? `The home network is ${p.lan.ip} / ${p.lan.mask}.` : ""}
        </p>
      </FieldGroup>
      <DialogFooter>
        <Button type="submit" size="pill" className="w-full sm:w-auto" disabled={p.pending}>
          {t.kind === "edit" ? "Save" : "Reserve"}
        </Button>
      </DialogFooter>
    </form>
  );
}

// Add or edit one reservation. Server refusals (address in use, outside the
// network, ...) come back as toasts.
export function ReservationDialog(p: {
  target: ReservationTarget | null;
  onClose: () => void;
  choices?: readonly ClientView[];
  lan?: { ip: string; mask: string } | null;
  pending: boolean;
  onSubmit: (target: ReservationTarget, v: ReservationForm) => void;
}) {
  const t = p.target;
  return (
    <FormDialog
      open={t !== null}
      onOpenChange={(o) => !o && p.onClose()}
      title={t?.kind === "edit" ? "Edit reservation" : "Add a reservation"}
      description="The router always gives this device the same IP address."
    >
      {t ? (
        <ReservationFormBody
          // A fresh form per target, so nothing carries over.
          key={t.kind === "edit" ? `e:${t.mac}` : `a:${t.fixed?.mac ?? ""}`}
          target={t}
          choices={p.choices ?? []}
          lan={p.lan ?? null}
          pending={p.pending}
          onSubmit={(v) => {
            p.onSubmit(t, v);
            p.onClose();
          }}
        />
      ) : null}
    </FormDialog>
  );
}
