import { Freshness } from "@/components/Freshness";
import { SubPageBar } from "@/components/PageHeader";
import { Unavailable } from "@/components/shell/Unavailable";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Skeleton } from "@/components/ui/skeleton";
import { Card, InfoRow, SectionLabel } from "@/features/ipv6/rows";
import { useIptv, useMacClone, useWanPort } from "./useWan";

const yn = (v: boolean | null) => (v === null ? null : v ? "On" : "Off");

function Shell(p: {
  title: string;
  q: {
    isPending: boolean;
    error: unknown;
    data?: { readAt: number; stale: boolean; readOnlyReason: string };
  };
  children: React.ReactNode;
}) {
  const d = p.q.data;
  return (
    <div className="max-w-160">
      <SubPageBar title={p.title} backTo="/more/advanced" />
      <Freshness readAt={d?.readAt} stale={d?.stale || (!!p.q.error && !d)} />
      <div className="flex flex-col gap-3">
        {p.q.isPending ? (
          <Skeleton className="h-40 w-full rounded-2xl" />
        ) : d ? (
          <>
            <Alert role="note" className="rounded-xl border-0 bg-surface-2">
              <AlertDescription>{d.readOnlyReason}</AlertDescription>
            </Alert>
            {p.children}
          </>
        ) : (
          <Unavailable error={p.q.error} />
        )}
      </div>
    </div>
  );
}

export function MacCloneScreen() {
  const q = useMacClone();
  const v = q.data;
  return (
    <Shell title="MAC Clone" q={q}>
      {v && (
        <>
          <Card>
            <InfoRow label="MAC Clone" value={yn(v.enabled)} />
          </Card>
          {v.devices && (
            <>
              <SectionLabel>Devices the app offers</SectionLabel>
              <Card>
                {v.devices.map((d) => (
                  <InfoRow key={d.mac} label={d.name || "Unnamed device"} value={d.mac} />
                ))}
              </Card>
            </>
          )}
        </>
      )}
    </Shell>
  );
}

export function WanPortScreen() {
  const q = useWanPort();
  const v = q.data;
  return (
    <Shell title="WAN Port" q={q}>
      {v && (
        <>
          <Card>
            <InfoRow label="Mode" value={v.mode} />
            <InfoRow
              label="Fixed Port"
              value={v.fixedPort === null || v.fixedPort < 0 ? "None" : String(v.fixedPort)}
            />
            <InfoRow
              label="Linked Port"
              value={v.linkedPort === null ? null : String(v.linkedPort)}
            />
          </Card>
          <SectionLabel>Ports</SectionLabel>
          <Card>
            {v.ports.map((p) => (
              <InfoRow
                key={p.port}
                label={`Port ${p.port}${p.isIptv ? " (IPTV)" : ""}`}
                value={p.speedMbps === null ? "No link" : `${p.speedMbps} Mbps`}
              />
            ))}
          </Card>
        </>
      )}
    </Shell>
  );
}

export function IptvScreen() {
  const q = useIptv();
  const v = q.data;
  return (
    <Shell title="IPTV/VLAN" q={q}>
      {v && (
        <>
          <Card>
            <InfoRow label="IPTV/VLAN" value={yn(v.iptvEnabled)} />
            <InfoRow label="Mode" value={v.mode} />
            <InfoRow label="VLAN ID" value={v.vlanId} />
            <InfoRow label="Priority" value={v.vlanPriority} />
            <InfoRow label="IPTV Port" value={v.portMode} />
          </Card>
          <SectionLabel>Internet VLAN</SectionLabel>
          <Card>
            <InfoRow label="802.1Q Tag" value={yn(v.vlanEnabled)} />
            <InfoRow label="Supported" value={yn(v.vlanSupported)} />
          </Card>
        </>
      )}
    </Shell>
  );
}
