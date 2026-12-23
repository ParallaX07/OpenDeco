import { ECO_CUSTOM_ON_REASON, type ecoRequestSchema, type EcoView } from "@shared/schemas/wifi";
import type { z } from "zod";
import { Freshness } from "@/components/Freshness";
import { SubPageBar } from "@/components/PageHeader";
import { Unavailable } from "@/components/shell/Unavailable";
import { Skeleton } from "@/components/ui/skeleton";
import { WritesOffNote } from "@/components/WritesOffNote";
import { useWritesOn } from "@/hooks/useWritesOn";
import { minutesToClock } from "@/lib/wifi";
import { Card, InfoRow, SwitchRow } from "../ipv6/rows";
import { NotVerified } from "./NotVerified";
import { WifiSchedule } from "./WifiSchedule";
import { useEco, useJobActive, useSaveEco, useWifi } from "./useWifi";

type Eco = NonNullable<EcoView["eco"]>;

const values = (e: Eco): z.infer<typeof ecoRequestSchema> => ({
  enabled: e.enabled,
  scheduleMode: e.scheduleMode === "custom" ? "custom" : "all_day",
  timeBegin: e.timeBegin,
  timeEnd: e.timeEnd,
});

// On and off only: a change of the time has not been written to this Deco, so it is shown.
function EcoBody({ eco, verified }: { eco: Eco; verified: boolean }) {
  const save = useSaveEco();
  const writesOn = useWritesOn("eco");
  const busy = useJobActive();
  const locked = !writesOn || busy || save.isPending || !verified;
  // As the gate: it is only turned on with low_power all day, as the Deco holds it.
  const onTried = eco.type === "low_power" && eco.scheduleMode === "all_day";
  return (
    <>
      <WritesOffNote area="eco" show={!writesOn} />
      <Card>
        <SwitchRow
          label="ECO Mode"
          helper="2.4 GHz only. Devices may drop for 15-30 s when it switches."
          checked={eco.enabled}
          disabled={locked || (!eco.enabled && !onTried)}
          onChange={(enabled) => save.mutate({ ...values(eco), enabled })}
        />
        <InfoRow
          label="Time"
          value={
            eco.scheduleMode === "custom"
              ? `${minutesToClock(eco.timeBegin)} to ${minutesToClock(eco.timeEnd)}, router time`
              : "All day"
          }
        />
      </Card>
      <NotVerified show={!verified} />
      <NotVerified show={verified} what="Changing the time" />
      {verified && !eco.enabled && !onTried && (
        <p className="px-1 text-[13px] text-ink-muted">{ECO_CUSTOM_ON_REASON}.</p>
      )}
    </>
  );
}

export function EcoScreen() {
  const eco = useEco();
  const wifi = useWifi();
  const view = eco.data;
  return (
    <div className="max-w-160">
      <SubPageBar title="ECO Mode" />
      <Freshness
        readAt={view?.readAt}
        stale={view?.stale || eco.isError}
        refreshing={view?.refreshing && !eco.isError}
      />
      <div className="flex flex-col gap-3">
        {eco.isPending || wifi.isPending ? (
          <div className="flex flex-col gap-3" aria-busy="true">
            <Skeleton className="h-36 w-full rounded-2xl" />
            <Skeleton className="h-16 w-full rounded-2xl" />
          </div>
        ) : view ? (
          <>
            {view.eco ? (
              <EcoBody eco={view.eco} verified={view.verified} />
            ) : (
              <p className="px-1 text-sm text-ink-muted">Not reported by this Deco.</p>
            )}
            {wifi.data && <WifiSchedule view={wifi.data} />}
          </>
        ) : (
          <Unavailable error={eco.error} />
        )}
      </div>
    </div>
  );
}
