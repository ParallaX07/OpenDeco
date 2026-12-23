import { WPS_CONFIRM, type WpsView, type wpsRequestSchema } from "@shared/schemas/wifi";
import { useState } from "react";
import type { z } from "zod";
import { Freshness } from "@/components/Freshness";
import { SubPageBar } from "@/components/PageHeader";
import { Unavailable } from "@/components/shell/Unavailable";
import { TypedConfirmDialog } from "@/components/TypedConfirmDialog";
import { Button } from "@/components/ui/button";
import { Item, ItemActions, ItemContent, ItemDescription, ItemTitle } from "@/components/ui/item";
import { Skeleton } from "@/components/ui/skeleton";
import { WritesOffNote } from "@/components/WritesOffNote";
import { useWritesOn } from "@/hooks/useWritesOn";
import { Card } from "../ipv6/rows";
import { NotVerified } from "./NotVerified";
import { useJobActive, useSaveWps, useWps } from "./useWifi";

type Device = WpsView["devices"][number];
type Request = Omit<z.infer<typeof wpsRequestSchema>, "confirm">;

function status(d: Device): string {
  if (d.scanning) return `Waiting for a device, ${d.remainingSeconds} s left`;
  if (d.joined) return "A device joined";
  return d.errorCode === 0 ? "Ready" : `Failed (code ${d.errorCode})`;
}

function WpsBody({ view }: { view: WpsView }) {
  const save = useSaveWps();
  const writesOn = useWritesOn("wps");
  const busy = useJobActive() || save.isPending;
  const [pending, setPending] = useState<Request | null>(null);
  const scanning = view.devices.some((d) => d.scanning);
  const locked = !writesOn || busy || !view.verified || view.hidden;
  return (
    <>
      <WritesOffNote area="wps" show={!writesOn} />
      <p className="px-1 text-[13px] text-ink-muted">
        Press Start, then press the WPS button on your device within {view.seconds} seconds.
      </p>
      {view.hidden && (
        <p className="px-1 text-[13px] text-ink-muted">
          WPS is not available while the network name is hidden.
        </p>
      )}
      <Card>
        {view.devices.map((d) => (
          <Item key={d.id} size="row" className="justify-between gap-4">
            <ItemContent className="min-w-0 gap-0">
              <ItemTitle className="line-clamp-none text-base">
                {d.name}
                {d.main ? " (Main)" : ""}
              </ItemTitle>
              <ItemDescription className="text-[13px] text-ink-muted">{status(d)}</ItemDescription>
            </ItemContent>
            <ItemActions>
              <Button
                size="pill"
                variant="secondary"
                className="min-w-20"
                // One Deco at a time.
                disabled={locked || (scanning && !d.scanning)}
                onClick={() =>
                  setPending({ deviceId: d.id, action: d.scanning ? "stop" : "start" })
                }
              >
                {d.scanning ? "Stop" : "Start"}
              </Button>
            </ItemActions>
          </Item>
        ))}
      </Card>
      <NotVerified show={!view.verified} />
      <TypedConfirmDialog
        open={pending !== null}
        onOpenChange={(o) => !o && setPending(null)}
        title={pending?.action === "stop" ? "Stop WPS?" : "Start WPS?"}
        description={
          pending?.action === "stop" ? (
            <p>This closes the window. A device that already joined stays on your network.</p>
          ) : (
            <p>
              For 2 minutes, anyone nearby who presses WPS joins your main network. Stopping does
              not undo a join.
            </p>
          )
        }
        expected={WPS_CONFIRM}
        confirmLabel={pending?.action === "stop" ? "Stop" : "Start"}
        pending={save.isPending}
        onConfirm={(confirm) => {
          if (pending) save.mutate({ ...pending, confirm });
          setPending(null);
        }}
      />
    </>
  );
}

export function WpsScreen() {
  const wps = useWps();
  const view = wps.data;
  return (
    <div className="max-w-160">
      <SubPageBar title="WPS" />
      <Freshness
        readAt={view?.readAt}
        stale={view?.stale || wps.isError}
        refreshing={view?.refreshing && !wps.isError}
      />
      <div className="flex flex-col gap-3">
        {wps.isPending ? (
          <Skeleton className="h-36 w-full rounded-2xl" />
        ) : view ? (
          <WpsBody view={view} />
        ) : (
          <Unavailable error={wps.error} />
        )}
      </div>
    </div>
  );
}
