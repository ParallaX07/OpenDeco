import { Freshness } from "@/components/Freshness";
import { SubPageBar } from "@/components/PageHeader";
import { Unavailable } from "@/components/shell/Unavailable";
import { Skeleton } from "@/components/ui/skeleton";
import { WritesOffNote } from "@/components/WritesOffNote";
import { useWritesOn } from "@/hooks/useWritesOn";
import { Card, SwitchRow } from "../ipv6/rows";
import { useJobActive, useSaveBeamforming, useSaveFastRoaming, useWifiSwitch } from "./useWifi";

function ToggleScreen(p: {
  title: string;
  helper: string;
  kind: "fast-roaming" | "beamforming";
  save: ReturnType<typeof useSaveFastRoaming>;
}) {
  const wifi = useWifiSwitch(p.kind);
  const writesOn = useWritesOn("wifi");
  const busy = useJobActive() || p.save.isPending;
  const value = wifi.data?.enabled ?? null;
  return (
    <div className="max-w-160">
      <SubPageBar title={p.title} backTo="/more/advanced" />
      <Freshness
        readAt={wifi.data?.readAt}
        stale={wifi.data?.stale || wifi.isError}
        refreshing={wifi.data?.refreshing && !wifi.isError}
      />
      <div className="flex flex-col gap-3">
        {wifi.isPending ? (
          <Skeleton className="h-16 w-full rounded-2xl" />
        ) : wifi.data ? (
          <>
            <WritesOffNote area="wifi" show={!writesOn} />
            <Card>
              <SwitchRow
                label={p.title}
                helper={value === null ? "Not reported by this Deco." : p.helper}
                checked={value ?? false}
                onChange={(enabled) => p.save.mutate({ enabled })}
                disabled={!writesOn || busy || value === null}
              />
            </Card>
          </>
        ) : (
          <Unavailable error={wifi.error} />
        )}
      </div>
    </div>
  );
}

export function FastRoamingScreen() {
  return (
    <ToggleScreen
      title="Fast Roaming"
      kind="fast-roaming"
      helper="Lets devices move between Decos faster (802.11r). A few older devices cannot connect while it is on."
      save={useSaveFastRoaming()}
    />
  );
}

export function BeamformingScreen() {
  return (
    <ToggleScreen
      title="Beamforming"
      kind="beamforming"
      helper="Focuses the Wi-Fi signal toward your devices for a stronger connection."
      save={useSaveBeamforming()}
    />
  );
}
