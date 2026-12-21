import { zodResolver } from "@hookform/resolvers/zod";
import { LAN_AUTO_REVERT_NOTE } from "@shared/cadence";
import {
  LAN_IP_CONFIRM,
  lanIpFieldsSchema,
  type LanIpFields,
  type LanIpView,
} from "@shared/schemas/lanIp";
import { Info, TriangleAlert } from "lucide-react";
import { useState } from "react";
import { useForm } from "react-hook-form";
import { TypedConfirmDialog } from "@/components/TypedConfirmDialog";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Card } from "@/features/ipv6/rows";
import { Shell } from "@/features/wan/AdvancedScreens";
import { toastFirstFieldError } from "@/lib/forms";
import { useLanIp, useSaveLanIp } from "./useLan";

const SUBMIT_CLASS = "w-full disabled:bg-surface-2 disabled:text-ink-muted disabled:opacity-100";

// Said before the word is typed, and again in the confirmation. The Deco may or may not carry the
// DHCP pool, the reservations, the port forwards and the routes over to the new network: unknown.
export function LanIpWarning({ view }: { view: LanIpView }) {
  const touched = [
    view.reservedIps?.length ? `${view.reservedIps.length} Address Reservation(s)` : null,
    view.portForwardCount ? `${view.portForwardCount} port forwarding rule(s)` : null,
    view.routeCount ? `${view.routeCount} static route(s)` : null,
    view.pool ? `the DHCP pool ${view.pool.start} to ${view.pool.end}` : null,
  ].filter(Boolean);
  return (
    <Alert className="rounded-xl border-0 bg-surface-2" data-testid="lan-ip-warning">
      <TriangleAlert aria-hidden />
      <AlertTitle>Every device gets a new address</AlertTitle>
      <AlertDescription>
        <p>
          All devices, including this computer ({view.hostIps.join(", ") || "address unknown"}), are
          moved to the new network, and this panel must find the Deco again at the new address.
        </p>
        <p>
          Before you save, give this computer a second address in the new network, on the same
          network port that faces the Deco (for example 192.168.70.50 for a new network of
          192.168.70.x). Without it the panel cannot reach the Deco to check or revert the change,
          and the change is refused.
        </p>
        <p>
          It is not known whether the Deco moves{" "}
          {touched.length
            ? touched.join(", ")
            : "its DHCP pool, reservations, port forwards and routes"}{" "}
          with it. Check them afterwards.
        </p>
      </AlertDescription>
    </Alert>
  );
}

function LanIpForm({ view, writesOn }: { view: LanIpView; writesOn: boolean }) {
  const save = useSaveLanIp(view.version);
  const f = useForm<LanIpFields>({
    resolver: zodResolver(lanIpFieldsSchema),
    values: { ip: view.ip, mask: view.mask as LanIpFields["mask"] },
    resetOptions: { keepDirtyValues: true },
  });
  const [toConfirm, setToConfirm] = useState<LanIpFields | null>(null);
  const locked = !writesOn || !view.writable.ok;
  return (
    <>
      <form
        className="flex flex-col gap-3"
        onSubmit={f.handleSubmit((v) => setToConfirm(v), toastFirstFieldError)}
        noValidate
      >
        <Card>
          <FieldGroup className="gap-3 px-4 py-3">
            <Field>
              <FieldLabel htmlFor="lan-ip">IP Address</FieldLabel>
              <Input
                id="lan-ip"
                className="h-11"
                autoComplete="off"
                spellCheck={false}
                inputMode="decimal"
                placeholder="192.168.68.1"
                disabled={locked}
                {...f.register("ip")}
              />
            </Field>
            <Field>
              <FieldLabel htmlFor="lan-mask">Subnet Mask</FieldLabel>
              <NativeSelect
                id="lan-mask"
                className="w-full [&_select]:h-11"
                disabled={locked}
                {...f.register("mask")}
              >
                {view.masks.map((m) => (
                  <NativeSelectOption key={m} value={m}>
                    {m}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            </Field>
          </FieldGroup>
        </Card>
        {writesOn && !view.writable.ok && (
          <Alert className="rounded-xl border-0 bg-surface-2" data-testid="lan-ip-unavailable">
            <Info aria-hidden />
            <AlertDescription>
              Changing the LAN IP is not available yet: {view.writable.reason}. Only a write-back of
              the current address has been tested on this Deco, so the panel refuses a change.
            </AlertDescription>
          </Alert>
        )}
        <LanIpWarning view={view} />
        {view.avoid === null && (
          <Alert className="rounded-xl border-0 bg-surface-2">
            <Info aria-hidden />
            <AlertDescription>
              The internet-side addresses could not be read, so a new network cannot be checked and
              nothing is sent.
            </AlertDescription>
          </Alert>
        )}
        <Button
          type="submit"
          size="pill"
          className={SUBMIT_CLASS}
          disabled={locked || !f.formState.isDirty || save.isPending}
        >
          Save
        </Button>
      </form>
      <TypedConfirmDialog
        open={toConfirm !== null}
        onOpenChange={(o) => !o && setToConfirm(null)}
        title="Change the LAN IP?"
        description={
          <div className="flex flex-col gap-3">
            <p>
              The Deco moves to {toConfirm?.ip} and every device gets a new address, so you may lose
              this connection. Stay on Ethernet and keep the Deco app ready on a phone.
            </p>
            <p>{LAN_AUTO_REVERT_NOTE}</p>
          </div>
        }
        expected={LAN_IP_CONFIRM}
        confirmLabel="Apply"
        pending={save.isPending}
        onConfirm={(confirm) => {
          if (toConfirm) save.mutate({ settings: toConfirm, confirm });
          setToConfirm(null);
        }}
      />
    </>
  );
}

export function LanIpScreen() {
  const q = useLanIp();
  return (
    <Shell title="LAN IP" area="lan" q={q}>
      {(writesOn) => q.data && <LanIpForm view={q.data} writesOn={writesOn} />}
    </Shell>
  );
}
