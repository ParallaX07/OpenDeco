import type { ClientView, ReservationView } from "@shared/schemas/clients";
import { Eye, EyeOff, Pencil, Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import { Freshness } from "@/components/Freshness";
import { SubPageBar } from "@/components/PageHeader";
import { Unavailable } from "@/components/shell/Unavailable";
import { Button } from "@/components/ui/button";
import { Empty, EmptyDescription } from "@/components/ui/empty";
import { Item, ItemActions, ItemContent, ItemDescription, ItemTitle } from "@/components/ui/item";
import { Skeleton } from "@/components/ui/skeleton";
import { WritesOffNote } from "@/components/WritesOffNote";
import { useWritesOn } from "@/hooks/useWritesOn";
import { Card } from "@/features/ipv6/rows";
import { useClients } from "@/hooks/useNetwork";
import { ConfirmDialog } from "./dialogs";
import { showMac } from "./clientUi";
import { ReservationDialog, type ReservationTarget } from "./ReservationDialog";
import {
  useAddReservation,
  useEditReservation,
  useRemoveReservation,
  useReservations,
} from "./useClientActions";

type Entry = ReservationView["reservations"][number];

export function reservationNote(view: ReservationView): string {
  if (view.maxCount !== null && view.reservations.length >= view.maxCount)
    return "The reservation list is full.";
  return "";
}

export function ReservationList(p: {
  view: ReservationView;
  writesOn: boolean;
  pending: boolean;
  onAdd: () => void;
  onEdit: (e: Entry) => void;
  onRemove: (e: Entry) => void;
}) {
  const [reveal, setReveal] = useState(false);
  const note = reservationNote(p.view);
  const full = p.view.maxCount !== null && p.view.reservations.length >= p.view.maxCount;
  return (
    <section aria-label="Address reservations" className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-2 border-b border-line pb-2">
        <h2 className="text-sm font-medium text-ink-muted">
          Reservations ({p.view.reservations.length}
          {p.view.maxCount !== null ? ` of ${p.view.maxCount}` : ""})
        </h2>
        <div className="flex items-center gap-1">
          <Button
            variant="ghost"
            size="icon-touch"
            onClick={() => setReveal((v) => !v)}
            aria-label={reveal ? "Hide MACs" : "Show MACs"}
            aria-pressed={reveal}
          >
            {reveal ? <EyeOff aria-hidden /> : <Eye aria-hidden />}
          </Button>
          <Button size="pill" disabled={!p.writesOn || full || p.pending} onClick={p.onAdd}>
            <Plus aria-hidden /> Add
          </Button>
        </div>
      </div>
      <WritesOffNote area="reservations" show={!p.writesOn} />
      <Card>
        {p.view.reservations.length === 0 && (
          <Empty>
            <EmptyDescription>No reserved addresses.</EmptyDescription>
          </Empty>
        )}
        {p.view.reservations.map((r) => {
          const name = r.name ?? "Unknown device";
          const locked = !p.writesOn || !r.editable || p.pending;
          return (
            <Item key={r.mac} size="row">
              <ItemContent className="min-w-0 gap-0">
                <ItemTitle className="w-full">
                  <span className="truncate" title={name}>
                    {name}
                  </span>
                </ItemTitle>
                <ItemDescription className="line-clamp-none break-all tabular-nums">
                  <span className="text-ink">{r.ip}</span>
                  <br />
                  MAC: {showMac(r.mac, reveal)}
                </ItemDescription>
              </ItemContent>
              <ItemActions>
                <Button
                  variant="ghost"
                  size="icon-touch"
                  disabled={locked}
                  aria-label={`Edit ${name}`}
                  onClick={() => p.onEdit(r)}
                >
                  <Pencil aria-hidden />
                </Button>
                <Button
                  variant="ghost"
                  size="icon-touch"
                  className="text-danger"
                  disabled={locked}
                  aria-label={`Remove ${name}`}
                  onClick={() => p.onRemove(r)}
                >
                  <Trash2 aria-hidden />
                </Button>
              </ItemActions>
            </Item>
          );
        })}
      </Card>
      {note ? (
        <p className="text-[13px] text-ink-muted" data-testid="reservations-note">
          {note}
        </p>
      ) : null}
    </section>
  );
}

export function ReservationsScreen() {
  const q = useReservations();
  const { data: clients } = useClients();
  const writesOn = useWritesOn("reservations");
  const add = useAddReservation();
  const edit = useEditReservation();
  const remove = useRemoveReservation();
  const [target, setTarget] = useState<ReservationTarget | null>(null);
  const [removing, setRemoving] = useState<Entry | null>(null);
  const pending = add.isPending || edit.isPending || remove.isPending;
  // Clients without a reservation (matched on the MAC as the router sends it).
  const reserved = new Set(q.data?.reservations.map((r) => r.mac.toLowerCase()));
  const choices: ClientView[] = (clients?.clients ?? []).filter(
    (c) => !reserved.has(c.mac.toLowerCase()),
  );
  return (
    <div>
      <SubPageBar title="Address Reservation" backTo="/more" />
      <Freshness
        readAt={q.data?.readAt}
        stale={q.data?.stale || q.isError}
        refreshing={q.data?.refreshing && !q.isError}
      />
      {q.isPending ? (
        <div className="flex flex-col gap-2" aria-busy="true">
          <div className="flex h-14 items-center border-b border-line">
            <Skeleton className="h-4 w-32" />
          </div>
          <Card>
            {[0, 1, 2].map((i) => (
              <Item key={i} size="row" className="h-19">
                <Skeleton className="h-4 w-1/2" />
              </Item>
            ))}
          </Card>
        </div>
      ) : q.data ? (
        <>
          <ReservationList
            view={q.data}
            writesOn={writesOn}
            pending={pending}
            onAdd={() => setTarget({ kind: "add" })}
            onEdit={(e) =>
              setTarget({ kind: "edit", mac: e.mac, name: e.name ?? "Unknown device", ip: e.ip })
            }
            onRemove={setRemoving}
          />
          <ReservationDialog
            target={target}
            onClose={() => setTarget(null)}
            choices={choices}
            lan={q.data.lan}
            pending={pending}
            onSubmit={(t, v) =>
              t.kind === "edit"
                ? edit.mutate({ mac: t.mac, ip: v.ip })
                : add.mutate({ mac: v.mac, ip: v.ip })
            }
          />
          <ConfirmDialog
            open={removing !== null}
            onOpenChange={(o) => !o && setRemoving(null)}
            title="Remove this reservation?"
            description={
              <p>
                {removing?.name ?? "This device"} may get a different IP address next time it
                connects.
              </p>
            }
            confirmLabel="Remove"
            danger
            pending={pending}
            onConfirm={() => {
              if (removing) remove.mutate({ mac: removing.mac });
              setRemoving(null);
            }}
          />
        </>
      ) : (
        <Unavailable error={q.error} />
      )}
    </div>
  );
}
