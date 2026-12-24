import type { WriteArea } from "@shared/writeAreas";
import {
  MAC_CLONE_MODE_LABELS,
  normalizeMac,
  type MacCloneMode,
  type MacCloneView,
} from "@shared/schemas/macClone";
import type { IptvView } from "@shared/schemas/iptv";
import type { WanPortView } from "@shared/schemas/wanPort";
import { cn } from "cn";
import { ChevronDown } from "lucide-react";
import { Freshness } from "@/components/Freshness";
import { SubPageBar } from "@/components/PageHeader";
import { Unavailable } from "@/components/shell/Unavailable";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { WritesOffNote } from "@/components/WritesOffNote";
import { Card, InfoRow, SectionLabel } from "@/features/ipv6/rows";
import { useStatus } from "@/hooks/useStatus";
import { useEntrance } from "@/lib/useEntrance";
import { activeProfile, IPTV_PROFILE_GROUPS, profileVlans } from "./iptvProfiles";
import { RowSkeletons } from "./RowSkeletons";
import { useIptv, useMacClone, useWanPort } from "./useWan";
import { ViewOnlyNote } from "./ViewOnlyNote";

const yn = (v: boolean | null) => (v === null ? null : v ? "On" : "Off");
// Shared frame: the sub-page bar, freshness, a skeleton while the first read
// loads, and the standing notices (writes off, or "not verified yet").
export function Shell(p: {
  title: string;
  area: WriteArea;
  backTo?: string;
  q: {
    isPending: boolean;
    error: unknown;
    data?: {
      readAt: number;
      stale: boolean;
      refreshing?: boolean;
      writable: { ok: boolean; reason: string | null };
    };
  };
  children: (writesOn: boolean) => React.ReactNode;
}) {
  const { data: status } = useStatus();
  const writesOn = status?.writes.includes(p.area) ?? false;
  const d = p.q.data;
  const entrance = useEntrance(!!d);
  return (
    <div>
      <SubPageBar title={p.title} backTo={p.backTo ?? "/more/advanced"} />
      <Freshness
        readAt={d?.readAt}
        stale={d?.stale || !!p.q.error}
        refreshing={d?.refreshing && !p.q.error}
      />
      <div className={cn("flex flex-col gap-3", entrance)}>
        {p.q.isPending ? (
          <RowSkeletons groups={[3]} />
        ) : d ? (
          <>
            <WritesOffNote area={p.area} show={!writesOn && d.writable.ok} />
            {!d.writable.ok && (
              <ViewOnlyNote testId="unwritable">Read-only. {d.writable.reason}.</ViewOnlyNote>
            )}
            {/* Controls stay locked while the write is not verified, whatever DECO_WRITES says. */}
            {p.children(writesOn && d.writable.ok)}
          </>
        ) : (
          <Unavailable error={p.q.error} />
        )}
      </div>
    </div>
  );
}

// MAC Clone, WAN Port and IPTV/VLAN are view only in this panel for good (decided 24 Dec 2026).
function ViewScreen<D extends { readAt: number; stale: boolean; refreshing?: boolean }>(p: {
  title: string;
  q: { isPending: boolean; error: unknown; data?: D };
  children: (view: D) => React.ReactNode;
}) {
  const d = p.q.data;
  const entrance = useEntrance(!!d);
  return (
    <div>
      <SubPageBar title={p.title} backTo="/more/advanced" />
      <Freshness
        readAt={d?.readAt}
        stale={d?.stale || !!p.q.error}
        refreshing={d?.refreshing && !p.q.error}
      />
      <div className={cn("flex flex-col gap-3", entrance)}>
        {p.q.isPending ? (
          <RowSkeletons groups={[3]} />
        ) : d ? (
          <>
            <ViewOnlyNote>View only. Change this in the Deco app.</ViewOnlyNote>
            {p.children(d)}
          </>
        ) : (
          <Unavailable error={p.q.error} />
        )}
      </div>
    </div>
  );
}

// --- MAC Clone ---

function MacCloneInfo({ view }: { view: MacCloneView }) {
  const device =
    view.mac && view.devices?.find((d) => normalizeMac(d.mac) === normalizeMac(view.mac!));
  return (
    <>
      <Card>
        <InfoRow label="MAC Clone" value={yn(view.enabled)} />
        {view.cloneMode && (
          <InfoRow
            label="Clone From"
            value={MAC_CLONE_MODE_LABELS[view.cloneMode as MacCloneMode] ?? view.cloneMode}
          />
        )}
        {view.mac && <InfoRow label="MAC Address" value={view.mac} />}
        {device && device.name && <InfoRow label="Device" value={device.name} />}
      </Card>
    </>
  );
}

export function MacCloneScreen() {
  return (
    <ViewScreen title="MAC Clone" q={useMacClone()}>
      {(view) => <MacCloneInfo view={view} />}
    </ViewScreen>
  );
}

// --- WAN Port ---

function WanPortInfo({ view }: { view: WanPortView }) {
  const valid = (n: number | null) => (n !== null && n >= 0 ? n : null);
  const fixed = view.mode === "fixed" ? valid(view.fixedPort) : null;
  const inUse = fixed ?? valid(view.linkedPort);
  return (
    <>
      <Card>
        <InfoRow
          label="Auto WAN Port"
          value={view.mode === null ? null : yn(view.mode === "auto")}
        />
        <InfoRow label="WAN Port In Use" value={inUse === null ? "Unknown" : `Port ${inUse}`} />
      </Card>
      {fixed !== null && (
        <p className="text-[13px] text-ink-muted">Modem cable must be in port {fixed}.</p>
      )}
      <SectionLabel>Ports</SectionLabel>
      <Card>
        {view.ports.map((p) => (
          <InfoRow
            key={p.port}
            label={`Port ${p.port}`}
            value={[
              p.speedMbps === null ? "No link" : `${p.speedMbps} Mbps`,
              inUse === null ? null : p.port === inUse ? "WAN" : "LAN",
              p.isIptv ? "IPTV" : null,
            ]
              .filter(Boolean)
              .join(" · ")}
          />
        ))}
      </Card>
    </>
  );
}

export function WanPortScreen() {
  return (
    <ViewScreen title="WAN Port" q={useWanPort()}>
      {(view) => <WanPortInfo view={view} />}
    </ViewScreen>
  );
}

// --- IPTV/VLAN ---

// The app's provider presets, to look a provider's VLAN IDs up.
function ProfileReference({ active }: { active: string | null }) {
  return (
    <Collapsible>
      <Card>
        <CollapsibleTrigger
          render={
            <Button
              variant="ghost"
              className="group h-14 w-full justify-between px-4 text-[15px] font-[550] max-md:rounded-none"
            />
          }
        >
          ISP profiles
          <ChevronDown
            className="size-5 text-ink-muted group-data-panel-open:rotate-180"
            aria-hidden
          />
        </CollapsibleTrigger>
      </Card>
      <CollapsibleContent className="flex flex-col gap-3 pt-3">
        {IPTV_PROFILE_GROUPS.map((g) => (
          <div key={g.country} className="flex flex-col gap-2">
            <SectionLabel>{g.country}</SectionLabel>
            <Card>
              {g.profiles.map((p) => (
                <div key={p.name} className="flex flex-col gap-0.5 px-4 py-3">
                  <div className="flex items-center justify-between gap-3">
                    <span className="min-w-0 text-[15px] font-[550]">{p.name}</span>
                    {p.name === active && <Badge>Active</Badge>}
                  </div>
                  <span className="text-[13px] text-ink-muted tabular-nums">{profileVlans(p)}</span>
                </div>
              ))}
            </Card>
          </div>
        ))}
      </CollapsibleContent>
    </Collapsible>
  );
}

const CUSTOM_PROFILE = "Customized Internet VLAN ID";

// One 802.1Q VLAN: its switch, then ID and priority. A "0" with everything off says nothing.
function VlanRows(p: {
  label: string;
  enabled: boolean | null;
  id: string | null;
  priority: string | null;
  allOff: boolean;
}) {
  const shown = (v: string | null) => v !== null && !(p.allOff && v === "0");
  return (
    <>
      <InfoRow label={p.label} value={yn(p.enabled)} />
      {shown(p.id) && <InfoRow label={`${p.label} ID`} value={p.id} />}
      {shown(p.priority) && <InfoRow label={`${p.label} Priority`} value={p.priority} />}
    </>
  );
}

function IptvInfo({ view }: { view: IptvView }) {
  const flags = [view.iptvEnabled, view.vlanEnabled, view.vlanIptvEnabled];
  // Off only when every part says so: a part that could not be read is unknown.
  const on = flags.includes(true) ? true : flags.includes(null) ? null : false;
  const profile = on ? (view.profile === CUSTOM_PROFILE ? "Custom" : view.profile) : null;
  return (
    <>
      <Card>
        <InfoRow label="IPTV/VLAN" value={yn(on)} />
        <InfoRow label="ISP Profile" value={on === null ? null : profile || "None"} />
        {view.iptvMode && <InfoRow label="IPTV mode" value={view.iptvMode} />}
        <VlanRows
          label="Internet VLAN"
          enabled={view.vlanEnabled}
          id={view.internetVlanId}
          priority={view.internetVlanPriority}
          allOff={on === false}
        />
        <VlanRows
          label="IPTV VLAN"
          enabled={view.vlanIptvEnabled}
          id={view.iptvVlanId}
          priority={view.iptvVlanPriority}
          allOff={on === false}
        />
        <InfoRow
          label="802.1Q Tag Supported"
          value={view.vlanSupported === null ? null : view.vlanSupported ? "Yes" : "No"}
        />
        <InfoRow label="IPTV Port" value={view.portMode} />
      </Card>
      <ProfileReference active={activeProfile(profile)} />
    </>
  );
}

export function IptvScreen() {
  return (
    <ViewScreen title="IPTV/VLAN" q={useIptv()}>
      {(view) => <IptvInfo view={view} />}
    </ViewScreen>
  );
}
