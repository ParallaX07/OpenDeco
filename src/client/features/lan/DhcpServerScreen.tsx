import { zodResolver } from "@hookform/resolvers/zod";
import { LAN_AUTO_REVERT_NOTE } from "@shared/cadence";
import { ipv4ToInt } from "@shared/ipv4";
import { dhcpRangeProblems } from "@shared/lanRules";
import {
  DHCP_CONFIRM,
  dhcpFieldsSchema,
  type DhcpFields,
  type DhcpView,
} from "@shared/schemas/dhcp";
import { ChevronRight, Eye, EyeOff, Info } from "lucide-react";
import { Link } from "@tanstack/react-router";
import { cn } from "cn";
import { useState } from "react";
import { useForm } from "react-hook-form";
import { toast } from "sonner";
import { TypedConfirmDialog } from "@/components/TypedConfirmDialog";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Empty, EmptyDescription } from "@/components/ui/empty";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Item, ItemActions, ItemContent, ItemDescription, ItemTitle } from "@/components/ui/item";
import { showMac } from "@/features/clients/clientUi";
import { Card, InfoRow, SectionLabel } from "@/features/ipv6/rows";
import { Shell } from "@/features/wan/AdvancedScreens";
import { toastFirstFieldError } from "@/lib/forms";
import { useDhcp, useSaveDhcp } from "./useLan";

const SUBMIT_CLASS = "w-full disabled:bg-surface-2 disabled:text-ink-muted disabled:opacity-100";
const FIELDS: { name: keyof DhcpFields; label: string; placeholder: string; hint?: string }[] = [
  { name: "startIp", label: "Start IP", placeholder: "192.168.68.100" },
  { name: "endIp", label: "End IP", placeholder: "192.168.68.250" },
  {
    name: "dns1",
    label: "Primary DNS",
    placeholder: "Automatic",
    hint: "Leave empty to let the Deco choose.",
  },
  { name: "dns2", label: "Secondary DNS", placeholder: "Automatic" },
];

const POOL_FIELDS: ReadonlySet<keyof DhcpFields> = new Set(["startIp", "endIp"]);

// What the pool must keep and whether the range being typed still does. Always the same rows, so
// typing never moves the layout.
export function KeepList(p: { keep: NonNullable<DhcpView["keep"]>; start: string; end: string }) {
  const s = ipv4ToInt(p.start);
  const e = ipv4ToInt(p.end);
  return (
    <Card>
      {p.keep.map((k) => {
        const n = ipv4ToInt(k.ip);
        const inside = s !== null && e !== null && n !== null && n >= s && n <= e;
        const known = s !== null && e !== null && n !== null;
        // inside: must stay in the pool (a lease or a reservation); outside: set by hand, must stay out
        const left = known && (k.side === "outside" ? inside : !inside);
        return (
          <Item key={k.ip} size="row" className="justify-between gap-4">
            <ItemContent className="min-w-0 gap-0">
              <ItemTitle className="text-base tabular-nums">{k.ip}</ItemTitle>
              <ItemDescription className="text-ink-muted">
                {k.why}: must stay {k.side === "outside" ? "outside" : "inside"} the pool
              </ItemDescription>
            </ItemContent>
            <span
              className={left ? "text-sm font-medium text-danger" : "text-sm text-ink-muted"}
              data-testid={left ? "left-out" : "kept"}
            >
              {left ? (k.side === "outside" ? "Covered" : "Left out") : "Kept"}
            </span>
          </Item>
        );
      })}
    </Card>
  );
}

// The Deco does not report when a lease ends on this model.
export function LeaseList(p: {
  leases: NonNullable<DhcpView["leases"]>;
  reservationsRead: boolean;
}) {
  const [reveal, setReveal] = useState(false);
  return (
    <section aria-label="DHCP client list" className="flex flex-col gap-2">
      <div className="flex items-center justify-between">
        <SectionLabel>DHCP Client List ({p.leases.length})</SectionLabel>
        <Button
          variant="ghost"
          size="icon-touch"
          onClick={() => setReveal((v) => !v)}
          aria-label={reveal ? "Hide MACs" : "Show MACs"}
          aria-pressed={reveal}
        >
          {reveal ? <EyeOff aria-hidden /> : <Eye aria-hidden />}
        </Button>
      </div>
      <Card>
        {p.leases.length === 0 && (
          <Empty>
            <EmptyDescription>No devices hold a lease.</EmptyDescription>
          </Empty>
        )}
        {p.leases.map((l) => (
          <Item
            key={`${l.mac}-${l.ip}`}
            size="row"
            className={cn("justify-between gap-4", l.clientMac && "hover:bg-surface-2")}
            render={l.clientMac ? <Link to="/clients" search={{ mac: l.clientMac }} /> : undefined}
          >
            <ItemContent className="min-w-0 gap-0">
              <ItemTitle className="w-full text-base">
                <span className="truncate">{l.name ?? "Unknown device"}</span>
                {l.reservedIp !== null && <Badge variant="secondary">Reserved</Badge>}
              </ItemTitle>
              <ItemDescription className="line-clamp-none text-ink-muted tabular-nums break-all">
                {showMac(l.mac, reveal)}
              </ItemDescription>
              {l.reservedIp !== null && l.reservedIp !== l.ip && (
                <ItemDescription className="line-clamp-none text-ink-muted tabular-nums">
                  Reserved address {l.reservedIp}
                </ItemDescription>
              )}
            </ItemContent>
            <ItemActions className="text-sm text-ink-muted tabular-nums">
              {l.ip}
              <ChevronRight className={cn("size-4", !l.clientMac && "invisible")} aria-hidden />
            </ItemActions>
          </Item>
        ))}
      </Card>
      <p className="px-1 text-[13px] text-ink-muted">
        The Deco does not report when a lease expires, so no expiry is shown.
        {p.reservationsRead
          ? ""
          : " The reservation list could not be read, so reserved addresses are not marked."}
      </p>
    </section>
  );
}

function DhcpForm({ view, writesOn }: { view: DhcpView; writesOn: boolean }) {
  const save = useSaveDhcp(view.version);
  const f = useForm<DhcpFields>({
    resolver: zodResolver(dhcpFieldsSchema),
    values: view.settings,
    resetOptions: { keepDirtyValues: true },
  });
  const [toConfirm, setToConfirm] = useState<DhcpFields | null>(null);
  const w = f.watch();
  const locked = !writesOn;
  const problems =
    view.lan && view.keep
      ? dhcpRangeProblems(w.startIp, w.endIp, {
          lan: view.lan,
          inUse: view.inUse,
          keep: view.keep,
        })
      : [];
  return (
    <>
      <form
        className="flex flex-col gap-3"
        onSubmit={f.handleSubmit((v) => {
          if (problems.length > 0) return void toast.error(problems[0]!.message);
          setToConfirm(v);
        }, toastFirstFieldError)}
        noValidate
      >
        <Card>
          <FieldGroup className="gap-3 px-4 py-3">
            {FIELDS.map((x) => (
              <Field key={x.name}>
                <FieldLabel htmlFor={`dhcp-${x.name}`}>{x.label}</FieldLabel>
                <Input
                  id={`dhcp-${x.name}`}
                  className="h-11"
                  autoComplete="off"
                  spellCheck={false}
                  inputMode="decimal"
                  placeholder={x.placeholder}
                  disabled={locked}
                  // Pool changes are refused until verified (job 79 verified DNS only); readOnly
                  // keeps the value in the form, unlike disabled.
                  readOnly={POOL_FIELDS.has(x.name)}
                  {...f.register(x.name)}
                />
                {x.hint && <FieldDescription>{x.hint}</FieldDescription>}
              </Field>
            ))}
          </FieldGroup>
          <InfoRow label="Default Gateway" value={view.gateway} />
          <InfoRow
            label="Addresses in use"
            value={view.inUse === null ? null : String(view.inUse)}
          />
          <InfoRow
            label="Smart DHCP"
            value={view.smart.enabled === null ? null : view.smart.enabled ? "On" : "Off"}
          />
        </Card>
        <Alert className="rounded-xl border-0 bg-surface-2" data-testid="dhcp-pool-locked">
          <Info aria-hidden />
          <AlertDescription>
            Changing the pool (Start IP, End IP) is not available yet: only the DNS servers have
            been verified on this Deco.
          </AlertDescription>
        </Alert>
        <Alert className="rounded-xl border-0 bg-surface-2">
          <Info aria-hidden />
          <AlertDescription>{view.smart.note}</AlertDescription>
        </Alert>
        <SectionLabel>Addresses the pool must keep in or out</SectionLabel>
        {view.keep ? (
          <KeepList keep={view.keep} start={w.startIp} end={w.endIp} />
        ) : (
          <Alert className="rounded-xl border-0 bg-surface-2">
            <Info aria-hidden />
            <AlertDescription>
              The reservations, this computer or the Deco units could not be read, so a new range
              cannot be checked and nothing is sent.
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
        title="Change the DHCP Server?"
        description={
          <div className="flex flex-col gap-3">
            <p>
              The Deco re-applies its DHCP server with the new DNS servers. Devices pick up the new
              DNS when their lease renews or they reconnect, and the internet can drop for a moment.
              Stay on Ethernet and keep the Deco app ready on a phone.
            </p>
            <p>{LAN_AUTO_REVERT_NOTE}</p>
            <p>
              The check cannot see a bad DNS server: devices only pick it up when their lease renews
              or they reconnect. Before you choose Keep Changes, reconnect one test device (turn its
              Wi-Fi off and on) and make sure it gets an address, shows the new DNS and can reach
              the internet.
            </p>
          </div>
        }
        expected={DHCP_CONFIRM}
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

export function DhcpServerScreen() {
  const q = useDhcp();
  return (
    <Shell title="DHCP Server" area="lan" q={q}>
      {(writesOn) =>
        q.data && (
          <>
            <DhcpForm view={q.data} writesOn={writesOn} />
            {q.data.leases ? (
              <LeaseList leases={q.data.leases} reservationsRead={q.data.reservationsRead} />
            ) : (
              <p className="px-1 text-[13px] text-ink-muted">
                The DHCP client list could not be read.
              </p>
            )}
          </>
        )
      }
    </Shell>
  );
}
