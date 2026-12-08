import { DIAL_TYPE_LABELS, type Ipv6View } from "@shared/schemas/ipv6";
import { useQueryClient } from "@tanstack/react-query";
import { queryKeys } from "@shared/query-keys";
import { useEffect, useState } from "react";
import { Freshness } from "@/components/Freshness";
import { SubPageBar } from "@/components/PageHeader";
import { Unavailable } from "@/components/shell/Unavailable";
import { Item, ItemGroup } from "@/components/ui/item";
import { Skeleton } from "@/components/ui/skeleton";
import { useStatus } from "@/hooks/useStatus";
import { isTerminal, useJobsStore } from "@/stores/jobs";
import { AddRuleFlow, RemoveRuleConfirm } from "./FirewallDialogs";
import { FirewallList } from "./FirewallList";
import { SettingsForm } from "./SettingsForm";
import { Card, InfoRow, SectionLabel } from "./rows";
import { useAddRule, useIpv6, useIpv6Firewall, useRemoveRule, useSaveIpv6 } from "./useIpv6";

function StatusCard({ view }: { view: Ipv6View }) {
  const { status, lan } = view;
  const type = status.connectionType
    ? (DIAL_TYPE_LABELS[status.connectionType as keyof typeof DIAL_TYPE_LABELS] ??
      status.connectionType)
    : view.enabled
      ? "Unknown"
      : "IPv6 is off";
  return (
    <>
      <Card>
        <InfoRow label="Internet Connection Type" value={type} />
        <InfoRow label="IP Address" value={status.address} />
        <InfoRow label="Primary DNS" value={status.dns1} />
        <InfoRow label="Secondary DNS" value={status.dns2} />
      </Card>
      <SectionLabel>LAN Info</SectionLabel>
      <Card>
        <InfoRow label="Address Prefix" value={lan.prefix} />
        <InfoRow label="IP Address" value={lan.address} />
      </Card>
    </>
  );
}

function Skeletons() {
  return (
    <div className="flex flex-col gap-3" aria-busy="true">
      {[4, 2, 3].map((rows, i) => (
        <ItemGroup
          key={i}
          className="gap-0 divide-y divide-line overflow-hidden rounded-2xl bg-surface"
        >
          {Array.from({ length: rows }, (_, j) => (
            <Item key={j} size="row">
              <Skeleton className="h-4 w-1/2" />
            </Item>
          ))}
        </ItemGroup>
      ))}
    </div>
  );
}

export function Ipv6Screen() {
  const qc = useQueryClient();
  const { data: status } = useStatus();
  const writesOn = status?.writes.includes("ipv6") ?? false;
  const fwWritesOn = status?.writes.includes("ipv6-firewall") ?? false;
  const ipv6 = useIpv6();
  const fw = useIpv6Firewall();
  const save = useSaveIpv6(ipv6.data!);
  const add = useAddRule(fw.data!);
  const remove = useRemoveRule(fw.data!);
  const [adding, setAdding] = useState(false);
  const [removing, setRemoving] = useState<{ id: string; name: string } | null>(null);

  // The router's answer is cached server-side for up to a poll window; once a
  // job ends the server drops it, so refetch.
  const job = useJobsStore((s) => s.current);
  const ended = job && isTerminal(job.state) ? `${job.id}:${job.state}` : null;
  useEffect(() => {
    if (ended) void qc.invalidateQueries({ queryKey: queryKeys.ipv6 });
  }, [ended, qc]);

  const view = ipv6.data;
  const busy = save.isPending || add.isPending || remove.isPending;
  return (
    <div className="max-w-160">
      <SubPageBar title="IPv6" backTo="/more/internet-connection" />
      <Freshness readAt={view?.readAt} stale={view?.stale} />
      <div className="flex flex-col gap-3">
        {ipv6.isPending ? (
          <Skeletons />
        ) : view ? (
          <>
            <StatusCard view={view} />
            {view.settings ? (
              <SettingsForm
                view={{ ...view, settings: view.settings }}
                writesOn={writesOn}
                pending={busy}
                onSave={(settings, confirm) => save.mutate({ settings, confirm })}
              />
            ) : (
              <p className="px-1 text-sm text-ink-muted">{view.settingsNote}</p>
            )}
          </>
        ) : (
          <Unavailable error={ipv6.error} />
        )}
        {fw.data ? (
          <>
            <FirewallList
              view={fw.data}
              writesOn={fwWritesOn}
              onAdd={() => setAdding(true)}
              onRemove={(id, name) => setRemoving({ id, name })}
            />
            <AddRuleFlow
              open={adding}
              onOpenChange={setAdding}
              pending={busy}
              onConfirm={(rule, confirm) => add.mutate({ rule, confirm })}
            />
            <RemoveRuleConfirm
              target={removing}
              onClose={() => setRemoving(null)}
              pending={busy}
              onConfirm={(id, confirm) => remove.mutate({ id, confirm })}
            />
          </>
        ) : null}
      </div>
    </div>
  );
}
