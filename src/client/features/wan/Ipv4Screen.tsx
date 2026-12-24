import { wanAutoRevertNote } from "@shared/cadence";
import { IPV4_CONFIRM, IPV4_TYPE_LABELS, type Ipv4View } from "@shared/schemas/ipv4";
import { Link } from "@tanstack/react-router";
import { cn } from "cn";
import { ChevronRight } from "lucide-react";
import { useState } from "react";
import { Freshness } from "@/components/Freshness";
import { SubPageBar } from "@/components/PageHeader";
import { Unavailable } from "@/components/shell/Unavailable";
import { TypedConfirmDialog } from "@/components/TypedConfirmDialog";
import { Item, ItemActions, ItemTitle } from "@/components/ui/item";
import { WritesOffNote } from "@/components/WritesOffNote";
import { useOverviewInternet } from "@/hooks/useNetwork";
import { useStatus } from "@/hooks/useStatus";
import { useEntrance } from "@/lib/useEntrance";
import { Card, InfoRow, SectionLabel, SwitchRow } from "@/features/ipv6/rows";
import { ConnectionHero } from "./ConnectionHero";
import { InternetTabs } from "./InternetTabs";
import { RowSkeletons } from "./RowSkeletons";
import { useIpv4, useSaveIpv4 } from "./useWan";
import { ViewOnlyNote } from "./ViewOnlyNote";

function Body({ view, writesOn }: { view: Ipv4View; writesOn: boolean }) {
  const save = useSaveIpv4(view);
  const [pendingPing, setPendingPing] = useState<boolean | null>(null);
  const s = view.status;
  const internet = useOverviewInternet();
  return (
    <>
      <ConnectionHero
        state={internet.data?.internet.status}
        address={s.ip}
        detail={
          s.connectionType ? (IPV4_TYPE_LABELS[s.connectionType] ?? s.connectionType) : undefined
        }
      />
      <WritesOffNote area="wan" show={!writesOn} />
      {writesOn && !view.writable.ping.ok && (
        <ViewOnlyNote testId="ipv4-unwritable">
          Read-only. {view.writable.ping.reason}.
        </ViewOnlyNote>
      )}
      <Card>
        <SwitchRow
          label="Ignore Ping from WAN"
          checked={view.ignorePing ?? false}
          onChange={setPendingPing}
          disabled={!writesOn || view.ignorePing === null || save.isPending}
        />
        <Item
          size="row"
          render={<Link to="/more/internet-ipv4-settings" />}
          className="justify-between gap-4"
        >
          <ItemTitle className="line-clamp-none">Internet Settings</ItemTitle>
          <ItemActions className="text-ink-muted">
            <ChevronRight className="size-5" aria-hidden />
          </ItemActions>
        </Item>
      </Card>
      <SectionLabel>Internet Connection</SectionLabel>
      <Card>
        <InfoRow label="Subnet Mask" value={s.mask} />
        <InfoRow label="Default Gateway" value={s.gateway} />
        <InfoRow label="Primary DNS" value={s.dns1} />
        <InfoRow label="Secondary DNS" value={s.dns2} />
      </Card>
      <TypedConfirmDialog
        open={pendingPing !== null}
        onOpenChange={(o) => !o && setPendingPing(null)}
        title={pendingPing ? "Ignore pings from the internet?" : "Answer pings from the internet?"}
        description={`This writes to the Deco's WAN settings. It can drop the connection for a few seconds. ${wanAutoRevertNote(s.connectionType === "pppoe")}`}
        expected={IPV4_CONFIRM}
        confirmLabel="Apply"
        pending={save.isPending}
        onConfirm={(confirm) => {
          if (pendingPing !== null) save.mutate({ kind: "ping", ignorePing: pendingPing, confirm });
          setPendingPing(null);
        }}
      />
    </>
  );
}

export function Ipv4Screen() {
  const { data: status } = useStatus();
  const writesOn = status?.writes.includes("wan") ?? false;
  const q = useIpv4();
  const entrance = useEntrance(!!q.data);
  return (
    <div>
      <SubPageBar title="Internet Connection" backTo="/more/internet-connection" />
      <Freshness
        readAt={q.data?.readAt}
        stale={q.data?.stale || q.isError}
        refreshing={q.data?.refreshing && !q.isError}
      />
      <div className="flex flex-col gap-3">
        <InternetTabs active="ipv4" />
        {q.isPending ? (
          <RowSkeletons groups={[2, 2, 4]} />
        ) : q.data ? (
          <div className={cn("flex flex-col gap-3", entrance)}>
            <Body view={q.data} writesOn={writesOn} />
          </div>
        ) : (
          <Unavailable error={q.error} />
        )}
      </div>
    </div>
  );
}
