import { zodResolver } from "@hookform/resolvers/zod";
import {
  GUEST_ACCESS_DIFFERS_REASON,
  GUEST_ON_REASON,
  KBPS_PER_MBPS,
  guestLimitRequestSchema,
  type WifiView,
} from "@shared/schemas/wifi";
import { useState } from "react";
import { Controller, useForm } from "react-hook-form";
import { toast } from "sonner";
import type { z } from "zod";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { toastFirstFieldError } from "@/lib/forms";
import { Card, ChoiceRow, SectionLabel, SwitchRow } from "../ipv6/rows";
import { NotVerified } from "./NotVerified";
import { EditPanel } from "./parts";
import { useSaveGuestLimit, useSaveLocalAccess } from "./useWifi";

type Limit = NonNullable<WifiView["guest"]["limit"]>;
type LimitValues = z.infer<typeof guestLimitRequestSchema>;

// -1 = not set.
const toMbps = (kbps: number) => (kbps < 0 ? undefined : Math.round(kbps / KBPS_PER_MBPS));
const speed = (kbps: number) => (kbps < 0 ? "not set" : `${toMbps(kbps)} Mbps`);
const typed = (v: unknown) => (v === "" || v === undefined ? undefined : Number(v));

function LimitForm(p: { limit: Limit; onSubmit: (v: LimitValues) => void }) {
  const f = useForm<LimitValues>({
    resolver: zodResolver(guestLimitRequestSchema),
    defaultValues: {
      enabled: p.limit.enabled,
      downstreamMbps: toMbps(p.limit.downstreamKbps),
      upstreamMbps: toMbps(p.limit.upstreamKbps),
    },
  });
  const { dirtyFields } = f.formState;
  return (
    <form
      noValidate
      onSubmit={f.handleSubmit((v) => {
        // An untouched speed is left out, so the server writes back exactly what it read.
        const req: LimitValues = { enabled: v.enabled };
        if (dirtyFields.downstreamMbps) req.downstreamMbps = v.downstreamMbps;
        if (dirtyFields.upstreamMbps) req.upstreamMbps = v.upstreamMbps;
        if (v.enabled === p.limit.enabled && Object.keys(req).length === 1) {
          return void toast.error("Nothing to change");
        }
        p.onSubmit(req);
      }, toastFirstFieldError)}
    >
      <FieldGroup className="gap-3">
        <Controller
          control={f.control}
          name="enabled"
          render={({ field }) => (
            <Card className="border border-line">
              <SwitchRow label="Bandwidth Limit" checked={field.value} onChange={field.onChange} />
            </Card>
          )}
        />
        <Field>
          <FieldLabel htmlFor="guest-down">Download (Mbps)</FieldLabel>
          <Input
            id="guest-down"
            type="number"
            inputMode="numeric"
            className="h-11"
            {...f.register("downstreamMbps", { setValueAs: typed })}
          />
        </Field>
        <Field>
          <FieldLabel htmlFor="guest-up">Upload (Mbps)</FieldLabel>
          <Input
            id="guest-up"
            type="number"
            inputMode="numeric"
            className="h-11"
            {...f.register("upstreamMbps", { setValueAs: typed })}
          />
        </Field>
        <Button type="submit" size="pill" className="w-full">
          Save
        </Button>
      </FieldGroup>
    </form>
  );
}

export function GuestExtras({ view, locked }: { view: WifiView; locked: boolean }) {
  const { localAccess, limit } = view.guest;
  const access = useSaveLocalAccess();
  const saveLimit = useSaveGuestLimit();
  const [asking, setAsking] = useState(false);
  const [editing, setEditing] = useState(false);
  // As the gate: limit and local access are only changed while the Guest Network is off.
  const guestOn = !view.guest.off;
  if (localAccess === null && limit === null) return null;
  return (
    <>
      <SectionLabel>Access</SectionLabel>
      <Card>
        {localAccess !== null && (
          <SwitchRow
            label="Allow Local Access"
            helper="Guests can access your local network devices."
            checked={localAccess}
            disabled={
              locked ||
              access.isPending ||
              !view.verified.guestAccess ||
              guestOn ||
              view.guest.accessDiffers
            }
            onChange={(on) => (on ? setAsking(true) : access.mutate({ localAccess: false }))}
          />
        )}
        {limit && (
          <ChoiceRow
            label="Bandwidth Limit"
            value={
              limit.enabled
                ? `${speed(limit.downstreamKbps)} down, ${speed(limit.upstreamKbps)} up`
                : "Off"
            }
            disabled={locked || saveLimit.isPending || !view.verified.guestLimit || guestOn}
            onClick={() => setEditing(true)}
          />
        )}
      </Card>
      <NotVerified show={!view.verified.guestAccess || !view.verified.guestLimit} />
      {guestOn && (view.verified.guestAccess || view.verified.guestLimit) && (
        <p className="px-1 text-[13px] text-ink-muted">{GUEST_ON_REASON}.</p>
      )}
      {!guestOn && view.verified.guestAccess && view.guest.accessDiffers && (
        <p className="px-1 text-[13px] text-ink-muted">{GUEST_ACCESS_DIFFERS_REASON}.</p>
      )}
      <Dialog open={asking} onOpenChange={setAsking}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Allow Local Access?</DialogTitle>
            <DialogDescription>
              Every guest will be able to reach your home network, including the Deco and the
              computer this panel runs on.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button size="pill" variant="secondary" onClick={() => setAsking(false)}>
              Cancel
            </Button>
            <Button
              size="pill"
              onClick={() => {
                setAsking(false);
                access.mutate({ localAccess: true, acknowledged: true });
              }}
            >
              Allow
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {limit && (
        <EditPanel open={editing} onOpenChange={setEditing} title="Bandwidth Limit">
          <LimitForm
            limit={limit}
            onSubmit={(v) => {
              setEditing(false);
              saveLimit.mutate(v);
            }}
          />
        </EditPanel>
      )}
    </>
  );
}
