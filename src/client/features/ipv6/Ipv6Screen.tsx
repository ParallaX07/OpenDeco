import { DIAL_TYPE_LABELS, type Ipv6View } from "@shared/schemas/ipv6";
import { useState } from "react";
import { Freshness } from "@/components/Freshness";
import { SubPageBar } from "@/components/PageHeader";
import { Unavailable } from "@/components/shell/Unavailable";
import { Item, ItemGroup } from "@/components/ui/item";
import { Skeleton } from "@/components/ui/skeleton";
import { InternetTabs } from "@/features/wan/InternetTabs";
import { useStatus } from "@/hooks/useStatus";
import type { FirewallView } from "@shared/schemas/ipv6";
import { RemoveRuleConfirm, RuleFlow } from "./FirewallDialogs";
import { FirewallList } from "./FirewallList";
import { SettingsForm } from "./SettingsForm";
import { Card, InfoRow, SectionLabel } from "./rows";
import {
  useAddRule,
  useEditRule,
  useIpv6,
  useIpv6Clients,
  useIpv6Firewall,
  useRemoveRule,
  useSaveIpv6,
} from "./useIpv6";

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
  const { data: status } = useStatus();
  const writesOn = status?.writes.includes("ipv6") ?? false;
  const fwWritesOn = status?.writes.includes("ipv6-firewall") ?? false;
  const ipv6 = useIpv6();
  const fw = useIpv6Firewall();
  const save = useSaveIpv6(ipv6.data!);
  const add = useAddRule(fw.data!);
  const remove = useRemoveRule(fw.data!);
  const edit = useEditRule();
  // The add or edit sheet; `editing` outlives closing so the title doesn't change on the way out.
  const [flow, setFlow] = useState<{
    open: boolean;
    editing?: { rule: FirewallView["rules"][number]; read: FirewallView["read"] };
  }>({ open: false });
  const [removing, setRemoving] = useState<FirewallView["rules"][number] | null>(null);
  const hasRules = !!fw.data?.ipv6Enabled && fw.data.rules.length > 0;
  const clients = useIpv6Clients(flow.open || hasRules);

  const openFlow = (editing?: {
    rule: FirewallView["rules"][number];
    read: FirewallView["read"];
  }) => {
    setFlow({ open: true, editing });
    // Already read for the list: the picker still wants a current one.
    if (hasRules && clients.isStale) void clients.refetch();
  };
  const view = ipv6.data;
  const busy = save.isPending || add.isPending || edit.isPending || remove.isPending;
  return (
    <div className="max-w-160">
      <SubPageBar title="IPv6" backTo="/more/internet-connection" />
      <Freshness
        readAt={view?.readAt}
        stale={view?.stale || ipv6.isError}
        refreshing={view?.refreshing && !ipv6.isError}
      />
      <div className="flex flex-col gap-3">
        <InternetTabs active="ipv6" />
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
                onSave={(settings, confirm, acceptUnverified) =>
                  save.mutate({ settings, confirm, acceptUnverified })
                }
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
              clients={clients.data?.clients}
              onAdd={() => openFlow()}
              onEdit={(rule) => openFlow({ rule, read: fw.data.read })}
              onRemove={setRemoving}
            />
            <RuleFlow
              open={flow.open}
              editing={flow.editing?.rule}
              onOpenChange={(open) => setFlow((f) => ({ ...f, open }))}
              pending={busy}
              clients={clients.data?.clients}
              clientsFailed={clients.isError}
              onConfirm={(rule, confirm) => {
                const e = flow.editing;
                if (e) edit.mutate({ id: e.rule.id, rule, basedOn: e.read, confirm });
                else add.mutate({ rule, confirm });
              }}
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
