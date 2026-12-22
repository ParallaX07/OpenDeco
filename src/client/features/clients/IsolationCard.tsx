// The Clients screen's list-wide settings: the global Device Isolation switch with the devices
// it affects, and Clear All for offline clients.

import {
  REMOVE_ALL_CONFIRM,
  clientIsolationViewSchema,
  type ClientIsolationView,
} from "@shared/schemas/clients";
import { queryKeys } from "@shared/query-keys";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { TypedConfirmDialog } from "@/components/TypedConfirmDialog";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { WritesOffNote } from "@/components/WritesOffNote";
import { useWritesOn } from "@/hooks/useWritesOn";
import { Card, SwitchRow } from "@/features/ipv6/rows";
import { api } from "@/lib/api";
import { ConfirmDialog } from "./dialogs";
import { useClearOffline, useGlobalIsolation } from "./useClientActions";

export function useClientIsolation() {
  return useQuery({
    queryKey: queryKeys.clientIsolation,
    queryFn: () => api("/api/client-isolation", clientIsolationViewSchema),
    retry: false,
  });
}

export function affectedText(v: Pick<ClientIsolationView, "devices">): string {
  return v.devices.length
    ? `Isolates: ${v.devices.map((d) => d.name).join(", ")}.`
    : "No device is on the isolation list.";
}

export function IsolationView(p: {
  view: ClientIsolationView;
  writesOn: boolean;
  pending: boolean;
  onSet: (enabled: boolean) => void;
}) {
  const { view } = p;
  const [next, setNext] = useState<boolean | null>(null);
  const state = view.enabled ? view.off : view.writable;
  return (
    <>
      <Card>
        <SwitchRow
          label="Device Isolation"
          helper={[affectedText(view), state.reason].filter(Boolean).join(" ")}
          checked={view.enabled}
          disabled={!p.writesOn || !state.ok || p.pending}
          onChange={setNext}
        />
      </Card>
      <ConfirmDialog
        open={next !== null}
        onOpenChange={(open) => !open && setNext(null)}
        title={next ? "Turn on Device Isolation?" : "Turn off Device Isolation?"}
        description={
          <p>
            {next
              ? `${affectedText(view)} Those devices keep internet access but can't reach the rest of your network.`
              : "Every device can reach the others again. The isolation list is kept."}
          </p>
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

export function IsolationCard() {
  const writesOn = useWritesOn("clients");
  const { data, isPending } = useClientIsolation();
  const set = useGlobalIsolation();
  return (
    <div className="flex flex-col gap-2">
      <WritesOffNote area="clients" show={!writesOn} />
      {isPending ? (
        <Skeleton className="h-20 w-full rounded-2xl" />
      ) : data ? (
        <IsolationView
          view={data}
          writesOn={writesOn}
          pending={set.isPending}
          onSet={(enabled) => set.mutate({ enabled })}
        />
      ) : null}
    </div>
  );
}

export function ClearAllView(p: {
  clearAll: ClientIsolationView["clearAll"];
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
  const { data } = useClientIsolation();
  const clear = useClearOffline();
  if (!data) return <Skeleton className="mt-2 h-11 w-full rounded-full" />;
  return (
    <ClearAllView
      clearAll={data.clearAll}
      writesOn={writesOn}
      pending={clear.isPending}
      onClear={(confirm) => clear.mutate({ confirm })}
    />
  );
}
