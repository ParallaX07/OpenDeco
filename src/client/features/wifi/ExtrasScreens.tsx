import { Freshness } from "@/components/Freshness";
import { SubPageBar } from "@/components/PageHeader";
import { Unavailable } from "@/components/shell/Unavailable";
import { WritesOffNote } from "@/components/WritesOffNote";
import { useWritesOn } from "@/hooks/useWritesOn";
import { useEntrance } from "@/lib/useEntrance";
import { cn } from "cn";
import { Card, SwitchRow } from "../ipv6/rows";
import { RowsSkeleton } from "./parts";
import { useJobActive, useSaveBeamforming, useSaveFastRoaming, useWifiSwitch } from "./useWifi";

function ToggleScreen(p: {
  title: string;
  helper?: string;
  kind: "fast-roaming" | "beamforming";
  save: ReturnType<typeof useSaveFastRoaming>;
}) {
  const wifi = useWifiSwitch(p.kind);
  const writesOn = useWritesOn("wifi");
  const busy = useJobActive() || p.save.isPending;
  const value = wifi.data?.enabled ?? null;
  const entrance = useEntrance(!!wifi.data);
  return (
    <div>
      <SubPageBar title={p.title} backTo="/more" />
      <Freshness
        readAt={wifi.data?.readAt}
        stale={wifi.data?.stale || wifi.isError}
        refreshing={wifi.data?.refreshing && !wifi.isError}
      />
      <div className={cn("flex flex-col gap-3", entrance)}>
        {wifi.isPending ? (
          <div aria-busy="true">
            <RowsSkeleton rows={1} />
          </div>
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
      helper="A few older devices can't connect while it is on."
      save={useSaveFastRoaming()}
    />
  );
}

export function BeamformingScreen() {
  return <ToggleScreen title="Beamforming" kind="beamforming" save={useSaveBeamforming()} />;
}
