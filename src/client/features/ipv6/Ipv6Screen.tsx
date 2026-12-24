import { DIAL_TYPE_LABELS, type Ipv6View } from "@shared/schemas/ipv6";
import { cn } from "cn";
import { useState } from "react";
import { Freshness } from "@/components/Freshness";
import { SubPageBar } from "@/components/PageHeader";
import { Unavailable } from "@/components/shell/Unavailable";
import { ConnectionHero } from "@/features/wan/ConnectionHero";
import { InternetTabs } from "@/features/wan/InternetTabs";
import { RowSkeletons } from "@/features/wan/RowSkeletons";
import { useStatus } from "@/hooks/useStatus";
import { lazyDialog } from "@/lib/lazy";
import { useEntrance } from "@/lib/useEntrance";
import type { FirewallView } from "@shared/schemas/ipv6";
import { FirewallList } from "./FirewallList";
import { RemoveRuleConfirm } from "./RemoveRuleConfirm";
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

const RuleFlow = lazyDialog(() => import("./FirewallDialogs").then((m) => m.RuleFlow));

function Hero({ view }: { view: Ipv6View }) {
  const { status } = view;
  const type = status.connectionType
    ? (DIAL_TYPE_LABELS[status.connectionType as keyof typeof DIAL_TYPE_LABELS] ??
      status.connectionType)
    : "Unknown";
  return (
    <ConnectionHero
      state={
        !view.enabled
          ? undefined
          : status.internet === "online" || status.internet === "offline"
            ? status.internet
            : "unknown"
      }
      note={view.enabled ? undefined : "IPv6 is off"}
      address={status.address}
      detail={view.enabled ? type : undefined}
    />
  );
}

// Technical details, below the settings and the firewall.
function Details({ view }: { view: Ipv6View }) {
  const { status, lan } = view;
  return (
    <>
      <SectionLabel>DNS</SectionLabel>
      <Card>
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
  const entrance = useEntrance(!!view);
  const busy = save.isPending || add.isPending || edit.isPending || remove.isPending;
  return (
    <div>
      <SubPageBar title="IPv6" backTo="/more/internet-connection" />
      <Freshness
        readAt={view?.readAt}
        stale={view?.stale || ipv6.isError}
        refreshing={view?.refreshing && !ipv6.isError}
      />
      <div className="flex flex-col gap-3">
        <InternetTabs active="ipv6" />
        {ipv6.isPending ? (
          <RowSkeletons groups={[2, 3]} />
        ) : view ? (
          <div className={cn("flex flex-col gap-3", entrance)}>
            <Hero view={view} />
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
              <p className="text-[13px] text-ink-muted">{view.settingsNote}</p>
            )}
          </div>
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
        {view ? <Details view={view} /> : null}
      </div>
    </div>
  );
}
