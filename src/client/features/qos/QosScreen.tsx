// QoS: the line's bandwidth and the devices with High Priority.

import { zodResolver } from "@hookform/resolvers/zod";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { useForm } from "react-hook-form";
import { NETWORK_POLL_MS } from "@shared/polling";
import { queryKeys } from "@shared/query-keys";
import {
  bandwidthFormSchema,
  QOS_CONFIRM,
  qosViewSchema,
  type BandwidthForm,
  type BandwidthRequest,
  type QosView,
} from "@shared/schemas/qos";
import { Freshness } from "@/components/Freshness";
import { SubPageBar } from "@/components/PageHeader";
import { Unavailable } from "@/components/shell/Unavailable";
import { TypedConfirmDialog } from "@/components/TypedConfirmDialog";
import { Button } from "@/components/ui/button";
import { DialogFooter } from "@/components/ui/dialog";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Item, ItemActions, ItemContent, ItemDescription, ItemTitle } from "@/components/ui/item";
import { Skeleton } from "@/components/ui/skeleton";
import { WritesOffNote } from "@/components/WritesOffNote";
import { useWritesOn } from "@/hooks/useWritesOn";
import { api } from "@/lib/api";
import { toastFirstFieldError } from "@/lib/forms";
import { priorityText } from "../clients/ClientSettingsRows";
import { usePost, useSetPriority } from "../clients/useClientActions";
import { useSpeedTests } from "../diagnostics/useSpeedOnu";
import { Card, InfoRow, SectionLabel, SwitchRow } from "../ipv6/rows";
import { NotVerified } from "../wifi/NotVerified";
import { SpeedTestFill } from "./SpeedFill";
import { EditPanel } from "../wifi/parts";
import { useJobActive } from "../wifi/useWifi";

type Bandwidth = NonNullable<QosView["bandwidth"]>;
// The last Cloudflare speed test, to warn about a cap far below it.
export type Measured = { down: number | null; up: number | null };

const useQos = () =>
  useQuery({
    queryKey: queryKeys.qos,
    queryFn: () => api("/api/qos", qosViewSchema),
    refetchInterval: NETWORK_POLL_MS,
    placeholderData: keepPreviousData,
    retry: false,
  });

const mbps = (v: number | null) => (v === null ? null : `${v} Mbps`);

// ceiling: "well below" is under half the last measured speed, in either direction.
export function capWarning(next: BandwidthForm, measured: Measured): string | null {
  const low = [
    measured.down !== null && next.downMbps < measured.down / 2
      ? `${Math.round(measured.down)} Mbps down`
      : null,
    measured.up !== null && next.upMbps < measured.up / 2
      ? `${Math.round(measured.up)} Mbps up`
      : null,
  ].filter(Boolean);
  return low.length
    ? `Your last speed test measured ${low.join(" and ")}. These values would slow your internet well below that.`
    : null;
}

function BandwidthEdit(p: { bandwidth: Bandwidth; onSubmit: (v: BandwidthForm) => void }) {
  const f = useForm<BandwidthForm>({
    resolver: zodResolver(bandwidthFormSchema),
    defaultValues: {
      downMbps: p.bandwidth.downMbps ?? Number.NaN,
      upMbps: p.bandwidth.upMbps ?? Number.NaN,
    },
  });
  const number = (name: keyof BandwidthForm, label: string) => (
    <Field>
      <FieldLabel htmlFor={`qos-${name}`}>{label}</FieldLabel>
      <Input
        id={`qos-${name}`}
        className="h-11 tabular-nums"
        type="number"
        inputMode="decimal"
        step="any"
        {...f.register(name, { valueAsNumber: true })}
      />
    </Field>
  );
  return (
    <form noValidate onSubmit={f.handleSubmit(p.onSubmit, toastFirstFieldError)}>
      <FieldGroup className="gap-3">
        {number("downMbps", "Download bandwidth (Mbps)")}
        {number("upMbps", "Upload bandwidth (Mbps)")}
        <SpeedTestFill
          max={p.bandwidth}
          onFill={(values) => {
            for (const [name, value] of Object.entries(values)) {
              f.setValue(name as keyof BandwidthForm, value);
            }
          }}
        />
        <DialogFooter>
          <Button type="submit" size="pill" className="w-full sm:w-auto">
            Save
          </Button>
        </DialogFooter>
      </FieldGroup>
    </form>
  );
}

export function BandwidthView(p: {
  bandwidth: Bandwidth;
  locked: boolean;
  measured: Measured;
  onSet: (req: BandwidthRequest) => void;
}) {
  const { bandwidth: b, locked } = p;
  const [editing, setEditing] = useState(false);
  const [ask, setAsk] = useState<BandwidthRequest | null>(null);
  const isSet = b.downMbps !== null && b.upMbps !== null;
  const down = ask?.downMbps ?? b.downMbps;
  const up = ask?.upMbps ?? b.upMbps;
  const warning =
    ask?.enable && down !== null && up !== null
      ? capWarning({ downMbps: down, upMbps: up }, p.measured)
      : null;
  return (
    <>
      <Card>
        <SwitchRow
          label="QoS"
          helper={
            isSet ? "Limits the whole line so priority can work." : "Set the bandwidth first."
          }
          checked={b.enabled}
          disabled={locked || (!b.enabled && !isSet)}
          onChange={(enable) => setAsk({ enable })}
        />
        <InfoRow label="Download bandwidth" value={mbps(b.downMbps)} />
        <InfoRow label="Upload bandwidth" value={mbps(b.upMbps)} />
      </Card>
      <Button size="pill" variant="secondary" disabled={locked} onClick={() => setEditing(true)}>
        Set bandwidth
      </Button>
      <EditPanel open={editing} onOpenChange={setEditing} title="Bandwidth">
        {editing ? (
          <BandwidthEdit
            bandwidth={b}
            onSubmit={(v) => {
              setEditing(false);
              setAsk({ enable: b.enabled, ...v });
            }}
          />
        ) : null}
      </EditPanel>
      {ask ? (
        <TypedConfirmDialog
          open
          onOpenChange={(open) => !open && setAsk(null)}
          title={ask.enable ? "Limit the line's speed?" : "Save with QoS off?"}
          description={
            <div className="flex flex-col gap-2">
              <p>
                {ask.enable
                  ? `The whole line, every device, is limited to ${down} Mbps down and ${up} Mbps up.`
                  : `QoS stays off. The Deco keeps ${down} Mbps down and ${up} Mbps up.`}
              </p>
              {isSet ? null : (
                <p>The Deco remembers that a bandwidth is set. That can't be undone.</p>
              )}
              {warning ? <p className="text-warn">{warning}</p> : null}
              <p>
                {b.enabled && !ask.enable
                  ? "Afterwards choose Keep Changes or Revert. With no answer, or a failed check, QoS stays off and writes stop; only Revert turns it back on."
                  : "Afterwards choose Keep Changes or Revert. With no answer it reverts."}
              </p>
            </div>
          }
          expected={QOS_CONFIRM}
          confirmLabel="Save"
          onConfirm={(confirm) => {
            p.onSet({ ...ask, confirm });
            setAsk(null);
          }}
        />
      ) : null}
    </>
  );
}

export function PriorityList(p: {
  devices: QosView["devices"];
  qosOn: boolean;
  writesOn: boolean;
  pending: boolean;
  onStop: (mac: string) => void;
}) {
  return (
    <>
      <SectionLabel>High Priority</SectionLabel>
      <Card>
        {p.devices.map((d) => (
          <Item key={d.mac} size="row" className="justify-between gap-4">
            <ItemContent className="min-w-0 gap-0">
              <ItemTitle className="line-clamp-none text-base">
                <Link to="/clients" search={{ mac: d.mac }} className="truncate">
                  {d.name}
                </Link>
              </ItemTitle>
              <ItemDescription className="text-[13px] text-ink-muted tabular-nums">
                {priorityText({ enabled: true, remainTime: d.remainTime })}
              </ItemDescription>
            </ItemContent>
            <ItemActions>
              <Button
                variant="outline"
                size="pill"
                disabled={!p.writesOn || p.pending}
                onClick={() => p.onStop(d.mac)}
              >
                Turn off
              </Button>
            </ItemActions>
          </Item>
        ))}
        <Item size="row" className="justify-between gap-4">
          <ItemContent className="min-w-0 gap-0">
            <ItemDescription className="line-clamp-none text-[13px] text-ink-muted">
              {p.qosOn
                ? p.devices.length
                  ? "Add devices from a device's page."
                  : "No device has High Priority. Add one from its page."
                : "High Priority works only with QoS on."}
            </ItemDescription>
          </ItemContent>
          <ItemActions>
            <Button
              variant="secondary"
              size="pill"
              nativeButton={false}
              render={<Link to="/clients" search={{}} />}
            >
              Clients
            </Button>
          </ItemActions>
        </Item>
      </Card>
    </>
  );
}

export function QosScreen() {
  const { data, error } = useQos();
  const writesOn = useWritesOn("qos");
  const clientsOn = useWritesOn("clients");
  const busy = useJobActive();
  const save = usePost<BandwidthRequest>(
    () => "/api/qos/bandwidth",
    (v) => v,
  );
  const priority = useSetPriority();
  const tests = useSpeedTests().data?.results;
  const measured: Measured = {
    down: tests?.find((t) => t.downloadMbps !== null)?.downloadMbps ?? null,
    up: tests?.find((t) => t.uploadMbps !== null)?.uploadMbps ?? null,
  };
  return (
    <div className="max-w-160">
      <SubPageBar title="QoS" />
      <Freshness readAt={data?.readAt} stale={data?.stale} />
      {!data && error ? (
        <Unavailable error={error} />
      ) : !data ? (
        <Skeleton className="h-50 rounded-2xl" />
      ) : (
        <div className="flex flex-col gap-3">
          <WritesOffNote area="qos" show={!writesOn} />
          <NotVerified show={!data.writable.ok} />
          {data.bandwidth ? (
            <BandwidthView
              bandwidth={data.bandwidth}
              locked={!writesOn || !data.writable.ok || busy || save.isPending}
              measured={measured}
              onSet={(req) => save.mutate(req)}
            />
          ) : (
            <p className="px-1 text-sm text-ink-muted">
              The Deco's bandwidth settings are not readable.
            </p>
          )}
          <PriorityList
            devices={data.devices}
            qosOn={data.bandwidth?.enabled === true}
            writesOn={clientsOn}
            pending={busy || priority.isPending}
            onStop={(mac) => priority.mutate({ mac, seconds: null })}
          />
        </div>
      )}
    </div>
  );
}
