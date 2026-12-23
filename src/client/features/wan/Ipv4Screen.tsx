import { wanAutoRevertNote } from "@shared/cadence";
import { IPV4_CONFIRM, IPV4_TYPE_LABELS, type Ipv4View } from "@shared/schemas/ipv4";
import { Link } from "@tanstack/react-router";
import { ChevronRight, Info } from "lucide-react";
import { useState } from "react";
import { Freshness } from "@/components/Freshness";
import { SubPageBar } from "@/components/PageHeader";
import { Unavailable } from "@/components/shell/Unavailable";
import { TypedConfirmDialog } from "@/components/TypedConfirmDialog";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Item, ItemActions, ItemGroup, ItemTitle } from "@/components/ui/item";
import { Skeleton } from "@/components/ui/skeleton";
import { WritesOffNote } from "@/components/WritesOffNote";
import { useStatus } from "@/hooks/useStatus";
import { Card, InfoRow, SectionLabel, SwitchRow } from "@/features/ipv6/rows";
import { InternetTabs } from "./InternetTabs";
import { useIpv4, useSaveIpv4 } from "./useWan";

function Skeletons() {
  return (
    <div className="flex flex-col gap-3" aria-busy="true">
      {[3, 6].map((rows, i) => (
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

function Body({ view, writesOn }: { view: Ipv4View; writesOn: boolean }) {
  const save = useSaveIpv4(view);
  const [pendingPing, setPendingPing] = useState<boolean | null>(null);
  const s = view.status;
  return (
    <>
      <WritesOffNote area="wan" show={!writesOn} />
      {writesOn && !view.writable.ping.ok && (
        <Alert className="rounded-xl border-0 bg-surface-2" data-testid="ipv4-unwritable">
          <Info aria-hidden />
          <AlertDescription>
            {view.writable.ping.reason}. The panel will refuse these changes.
          </AlertDescription>
        </Alert>
      )}
      <Card>
        <SwitchRow
          label="Ignore Ping from WAN"
          helper="The Deco does not answer pings from the internet."
          checked={view.ignorePing ?? false}
          onChange={setPendingPing}
          disabled={!writesOn || view.ignorePing === null || save.isPending}
        />
      </Card>
      <SectionLabel>Internet Connection</SectionLabel>
      <Card>
        <InfoRow
          label="Internet Connection Type"
          value={s.connectionType ? (IPV4_TYPE_LABELS[s.connectionType] ?? s.connectionType) : null}
        />
        <InfoRow label="IP Address" value={s.ip} />
        <InfoRow label="Subnet Mask" value={s.mask} />
        <InfoRow label="Default Gateway" value={s.gateway} />
        <InfoRow label="Primary DNS" value={s.dns1} />
        <InfoRow label="Secondary DNS" value={s.dns2} />
      </Card>
      <Card>
        <Item
          size="row"
          render={<Link to="/more/internet-ipv4-settings" />}
          className="justify-between gap-4 hover:bg-surface-2"
        >
          <ItemTitle className="line-clamp-none text-base">Internet Settings</ItemTitle>
          <ItemActions className="gap-1 text-ink-muted">
            <ChevronRight className="size-5" aria-hidden />
          </ItemActions>
        </Item>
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
  return (
    <div className="max-w-160">
      <SubPageBar title="Internet Connection" backTo="/more/internet-connection" />
      <Freshness
        readAt={q.data?.readAt}
        stale={q.data?.stale || q.isError}
        refreshing={q.data?.refreshing && !q.isError}
      />
      <div className="flex flex-col gap-3">
        <InternetTabs active="ipv4" />
        {q.isPending ? (
          <Skeletons />
        ) : q.data ? (
          <Body view={q.data} writesOn={writesOn} />
        ) : (
          <Unavailable error={q.error} />
        )}
      </div>
    </div>
  );
}
