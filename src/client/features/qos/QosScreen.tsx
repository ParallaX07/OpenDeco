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
import { FormFooter } from "@/components/FormFooter";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Item, ItemActions, ItemContent, ItemDescription, ItemTitle } from "@/components/ui/item";
import { Skeleton } from "@/components/ui/skeleton";
import { WritesOffNote } from "@/components/WritesOffNote";
import { useWritesOn } from "@/hooks/useWritesOn";
import { api } from "@/lib/api";
import { toastFirstFieldError } from "@/lib/forms";
import { useEntrance } from "@/lib/useEntrance";
import { cn } from "cn";
import { priorityText } from "../clients/priorityText";
import { usePost, useSetPriority } from "../clients/useClientActions";
import { useSpeedTests } from "../diagnostics/useSpeed";
import { Card, SectionLabel, SwitchRow } from "../ipv6/rows";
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
    queryFn: ({ signal }) => api("/api/qos", qosViewSchema, { signal }),
    refetchInterval: NETWORK_POLL_MS,
    placeholderData: keepPreviousData,
    retry: false,
  });

function Rate({ label, value }: { label: string; value: number | null }) {
  return (
    <div className="min-w-0">
      <p className="text-[13px] text-ink-muted">{label}</p>
      <p className="truncate leading-[52px] tabular-nums">
        {value === null ? (
          <span className="text-[22px] font-[350] text-ink-muted">Not set</span>
        ) : (
          <>
            <span className="text-[44px] font-[350] tracking-[-0.045em]">{value}</span>{" "}
            <span className="text-base text-ink-muted">Mbps</span>
          </>
        )}
      </p>
    </div>
  );
}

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
    ? `Your last speed test measured ${low.join(" and ")}. These values are far below that.`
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
        className="tabular-nums"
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
          qos={p.bandwidth}
          onFill={(values) => {
            for (const [name, value] of Object.entries(values)) {
              f.setValue(name as keyof BandwidthForm, value);
            }
          }}
        />
        <FormFooter>
          <Button type="submit" size="pill" className="w-full">
            Save
          </Button>
        </FormFooter>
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
  const [ask, setAsk] = useState<BandwidthForm | null>(null);
  const warning = ask ? capWarning(ask, p.measured) : null;
  return (
    <>
      <Card>
        {/* Turning QoS on or off is not tested on this Deco, so the panel only shows it. */}
        <SwitchRow
          label="QoS"
          helper={
            b.enabled ? "Turn off in the Deco app." : "Turn on in the Deco app to set bandwidth."
          }
          checked={b.enabled}
          disabled
          onChange={() => {}}
        />
      </Card>
      <div className="grid grid-cols-2 gap-4">
        <Rate label="Download bandwidth" value={b.downMbps} />
        <Rate label="Upload bandwidth" value={b.upMbps} />
      </div>
      <Button
        size="pill"
        variant="secondary"
        className="sm:self-start"
        disabled={locked || !b.enabled}
        onClick={() => setEditing(true)}
      >
        Set bandwidth
      </Button>
      <EditPanel open={editing} onOpenChange={setEditing} title="Bandwidth">
        {editing ? (
          <BandwidthEdit
            bandwidth={b}
            onSubmit={(v) => {
              setEditing(false);
              setAsk(v);
            }}
          />
        ) : null}
      </EditPanel>
      {ask ? (
        <TypedConfirmDialog
          open
          onOpenChange={(open) => !open && setAsk(null)}
          title="Change the bandwidth?"
          description={
            <div className="flex flex-col gap-2">
              <p>
                QoS is set to {ask.downMbps} Mbps down and {ask.upMbps} Mbps up. It is not a hard
                speed limit: faster downloads have been measured on this Deco.
              </p>
              {warning ? <p className="text-warn">{warning}</p> : null}
              <p>Afterwards choose Keep Changes or Revert. With no answer it reverts.</p>
            </div>
          }
          expected={QOS_CONFIRM}
          confirmLabel="Save"
          onConfirm={(confirm) => {
            p.onSet({ enable: true, ...ask, confirm });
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
              <ItemTitle className="line-clamp-none w-full">
                <Link
                  to="/clients"
                  search={{ mac: d.mac }}
                  title={d.name}
                  className="relative block min-w-0 after:absolute after:inset-x-0 after:-inset-y-3"
                >
                  <span className="block truncate">{d.name}</span>
                </Link>
              </ItemTitle>
              <ItemDescription className="text-[13px] text-ink-muted tabular-nums">
                {priorityText({ enabled: true, remainTime: d.remainTime })}
              </ItemDescription>
            </ItemContent>
            <ItemActions>
              <Button
                variant="secondary"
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
                  ? "Add from a device's page."
                  : "None yet. Add from a device's page."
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
  const entrance = useEntrance(data !== undefined);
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
    <div>
      <SubPageBar title="QoS" />
      <Freshness
        readAt={data?.readAt}
        stale={data?.stale || !!error}
        refreshing={data?.refreshing && !error}
      />
      {!data && error ? (
        <Unavailable error={error} />
      ) : !data ? (
        <div className="flex flex-col gap-3" aria-busy>
          <Skeleton className="h-14" />
          <Skeleton className="h-[72px]" />
          <Skeleton className="h-12" />
        </div>
      ) : (
        <div className={cn("flex flex-col gap-3", entrance)}>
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
            <p className="text-sm text-ink-muted">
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
