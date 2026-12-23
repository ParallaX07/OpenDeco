// The Clients screen's list-wide settings: the global Device Isolation switch with the devices
// it affects, and Clear All for offline clients.

import {
  REMOVE_ALL_CONFIRM,
  clearAllViewSchema,
  clientIsolationViewSchema,
  type ClearAllView as ClearAllData,
  type ClientIsolationView,
} from "@shared/schemas/clients";
import { queryKeys } from "@shared/query-keys";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Freshness } from "@/components/Freshness";
import { TypedConfirmDialog } from "@/components/TypedConfirmDialog";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { WritesOffNote } from "@/components/WritesOffNote";
import { useWritesOn } from "@/hooks/useWritesOn";
import { Item, ItemActions, ItemContent, ItemDescription, ItemTitle } from "@/components/ui/item";
import { Card, SectionLabel, SwitchRow } from "@/features/ipv6/rows";
import { api } from "@/lib/api";
import { ConfirmDialog } from "./dialogs";
import { useClearOffline, useGlobalIsolation, useSetIsolation } from "./useClientActions";

export function useClientIsolation() {
  return useQuery({
    queryKey: queryKeys.clientIsolation,
    queryFn: ({ signal }) => api("/api/client-isolation", clientIsolationViewSchema, { signal }),
    retry: false,
  });
}

// Its own request: it waits for more reads than the card does.
function useClearAll() {
  return useQuery({
    queryKey: queryKeys.clearAll,
    queryFn: ({ signal }) => api("/api/client-isolation/clear-all", clearAllViewSchema, { signal }),
    retry: false,
  });
}

export function affectedText(v: Pick<ClientIsolationView, "devices">): string {
  return v.devices.length
    ? `On the list: ${v.devices.map((d) => d.name).join(", ")}.`
    : "No device is on the isolation list.";
}

export function IsolationView(p: {
  view: ClientIsolationView;
  writesOn: boolean;
  pending: boolean;
  onSet: (enabled: boolean) => void;
  onRemove: (mac: string) => void;
}) {
  const { view } = p;
  const [next, setNext] = useState<boolean | null>(null);
  const state = view.enabled ? view.off : view.writable;
  const listed = view.devices.length;
  return (
    <>
      <Card>
        <SwitchRow
          label="Device Isolation"
          helper={
            state.reason ??
            "Devices on the list keep internet access but can't reach other devices at home."
          }
          checked={view.enabled}
          disabled={!p.writesOn || !state.ok || p.pending}
          onChange={setNext}
        />
      </Card>
      <SectionLabel>Isolated devices</SectionLabel>
      <Card>
        {listed ? (
          view.devices.map((d) => (
            <Item key={d.mac} size="row" className="justify-between gap-4">
              <ItemContent className="min-w-0 gap-0">
                <ItemTitle className="text-base">{d.name}</ItemTitle>
                <ItemDescription className="text-[13px] text-ink-muted">
                  {d.removeReason ?? (d.online ? "Online" : "Offline")}
                </ItemDescription>
              </ItemContent>
              <ItemActions>
                <Button
                  type="button"
                  variant="outline"
                  size="pill"
                  aria-label={`Remove ${d.name}`}
                  disabled={!p.writesOn || !view.enabled || !!d.removeReason || p.pending}
                  onClick={() => p.onRemove(d.mac)}
                >
                  Remove
                </Button>
              </ItemActions>
            </Item>
          ))
        ) : (
          <Item size="row">
            <ItemDescription className="text-sm text-ink-muted">
              No device is on the list. Add one from its page under Clients.
            </ItemDescription>
          </Item>
        )}
      </Card>
      <p className="min-h-10 px-1 text-[13px] text-ink-muted">
        {listed && !view.enabled
          ? "These do nothing while the switch is off. The panel can't remove them now: clear the list in the Deco app."
          : null}
      </p>
      <ConfirmDialog
        open={next !== null}
        onOpenChange={(open) => !open && setNext(null)}
        title={next ? "Turn on Device Isolation?" : "Turn off Device Isolation?"}
        description={
          next ? (
            <p>
              Devices you add to the list keep internet access but can't reach other devices at home
              (NAS, printers, this panel), nor they it.
            </p>
          ) : listed ? (
            <p>
              Every device can reach the others again. {affectedText(view)} The panel can't remove
              them while this is off, and can't turn it on again until the list is empty. To keep
              control here, remove them first; otherwise clear the list in the Deco app.
            </p>
          ) : (
            <p>Every device can reach the others again.</p>
          )
        }
        confirmLabel={next ? "Turn on" : "Turn off"}
        pending={p.pending}
        onConfirm={() => {
          p.onSet(next!);
          setNext(null);
        }}
      />
    </>
  );
}

// Its own status line: the isolation read can be stale while the client list is fresh.
export function IsolationCard() {
  const writesOn = useWritesOn("clients");
  const { data, isPending, isError } = useClientIsolation();
  const set = useGlobalIsolation();
  const remove = useSetIsolation();
  return (
    <div className="flex flex-col gap-2">
      <WritesOffNote area="clients" show={!writesOn} />
      <Freshness
        readAt={data?.readAt}
        stale={data?.stale || isError}
        refreshing={data?.refreshing && !isError}
      />
      {isPending ? (
        <Skeleton className="h-20 w-full rounded-2xl" />
      ) : data ? (
        <IsolationView
          view={data}
          writesOn={writesOn}
          pending={set.isPending || remove.isPending}
          onSet={(enabled) => set.mutate({ enabled })}
          onRemove={(mac) => remove.mutate({ mac, enabled: false })}
        />
      ) : null}
    </div>
  );
}

export function ClearAllView(p: {
  clearAll: Pick<ClearAllData, "count" | "writable">;
  writesOn: boolean;
  pending: boolean;
  onClear: (confirm: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const { count, writable } = p.clearAll;
  return (
    <div className="flex flex-col gap-1 pt-2">
      <Button
        type="button"
        variant="outline"
        size="pill"
        className="w-full text-danger"
        disabled={!p.writesOn || !writable.ok || p.pending}
        onClick={() => setOpen(true)}
      >
        Clear All
      </Button>
      <p className="min-h-5 px-1 text-center text-[13px] text-ink-muted">{writable.reason}</p>
      <TypedConfirmDialog
        open={open}
        onOpenChange={setOpen}
        title="Clear offline devices"
        description={
          <p>
            Removes {count} offline {count === 1 ? "device" : "devices"} from the Deco's list. This
            can't be undone. Blocked devices and devices with a reserved address are kept.
          </p>
        }
        expected={REMOVE_ALL_CONFIRM}
        confirmLabel="Clear All"
        pending={p.pending}
        onConfirm={(confirm) => {
          setOpen(false);
          p.onClear(confirm);
        }}
      />
    </div>
  );
}

export function ClearAll() {
  const writesOn = useWritesOn("clients");
  const { data, isPending } = useClearAll();
  const clear = useClearOffline();
  if (isPending) return <Skeleton className="mt-2 h-17 w-full rounded-2xl" />;
  if (!data) return null;
  return (
    <ClearAllView
      clearAll={data}
      writesOn={writesOn}
      pending={clear.isPending}
      onClear={(confirm) => clear.mutate({ confirm })}
    />
  );
}
