import {
  ECO_CONFIRM,
  ECO_CUSTOM_ON_REASON,
  type ecoRequestSchema,
  type EcoView,
} from "@shared/schemas/wifi";
import { useState } from "react";
import type { z } from "zod";
import { Freshness, freshnessOf } from "@/components/Freshness";
import { SubPageBar } from "@/components/PageHeader";
import { TypedConfirmDialog } from "@/components/TypedConfirmDialog";
import { Unavailable } from "@/components/shell/Unavailable";
import { WritesOffNote } from "@/components/WritesOffNote";
import { useWritesOn } from "@/hooks/useWritesOn";
import { useEntrance } from "@/lib/useEntrance";
import { minutesToClock } from "@/lib/wifi";
import { cn } from "cn";
import { Card, InfoRow, SwitchRow } from "../ipv6/rows";
import { NotVerified } from "./NotVerified";
import { RowsSkeleton } from "./parts";
import { WifiSchedule } from "./WifiSchedule";
import { useEco, useJobActive, useSaveEco, useWifiSchedule } from "./useWifi";

type Eco = NonNullable<EcoView["eco"]>;

const values = (e: Eco): Omit<z.infer<typeof ecoRequestSchema>, "confirm"> => ({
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
  // The switch position asked for, while the typed word is collected.
  const [asked, setAsked] = useState<boolean | null>(null);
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
          onChange={setAsked}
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
        <p className="text-[13px] text-ink-muted">{ECO_CUSTOM_ON_REASON}.</p>
      )}
      <TypedConfirmDialog
        open={asked !== null}
        onOpenChange={(open) => {
          if (!open) setAsked(null);
        }}
        title="Change ECO Mode?"
        description={
          <p>
            2.4 GHz Wi-Fi restarts for about 15-30 s. Devices on it drop until it is back. 5 GHz is
            not affected.
          </p>
        }
        expected={ECO_CONFIRM}
        confirmLabel="Apply"
        pending={save.isPending}
        onConfirm={(confirm) => {
          if (asked !== null) save.mutate({ ...values(eco), enabled: asked, confirm });
          setAsked(null);
        }}
      />
    </>
  );
}

export function EcoScreen() {
  // The schedule first: the server sends the newest request's reads first, and ECO Mode is
  // what this screen is for.
  const schedule = useWifiSchedule();
  const eco = useEco();
  const view = eco.data;
  const entrance = useEntrance(!!view);
  return (
    <div>
      <SubPageBar title="ECO Mode" />
      <Freshness {...freshnessOf(eco, schedule)} />
      <div className={cn("flex flex-col gap-3", entrance)}>
        {eco.isPending ? (
          <div aria-busy="true">
            <RowsSkeleton rows={2} />
          </div>
        ) : view?.eco ? (
          <EcoBody eco={view.eco} verified={view.verified} />
        ) : view ? (
          <p className="text-[13px] text-ink-muted">Not reported by this Deco.</p>
        ) : (
          <Unavailable error={eco.error} />
        )}
        {schedule.isPending ? (
          <div aria-busy="true" className="mt-4">
            <RowsSkeleton rows={1} />
          </div>
        ) : schedule.data ? (
          <WifiSchedule view={schedule.data} />
        ) : view ? (
          <Unavailable error={schedule.error} />
        ) : null}
      </div>
    </div>
  );
}
