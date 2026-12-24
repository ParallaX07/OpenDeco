import { zodResolver } from "@hookform/resolvers/zod";
import {
  clientNameSchema,
  deviceMetaFormSchema,
  META_ALIAS_MAX_CHARS,
  META_NOTES_MAX_CHARS,
  type ClientAccessView,
  type ClientDetailView,
  type ClientView,
  type DeviceMeta,
} from "@shared/schemas/clients";
import { Ban, Pencil, Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import { Controller, useForm } from "react-hook-form";
import { z } from "zod";
import { Button } from "@/components/ui/button";
import { FormFooter } from "@/components/FormFooter";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Item, ItemActions, ItemContent, ItemDescription, ItemTitle } from "@/components/ui/item";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { WritesOffNote } from "@/components/WritesOffNote";
import { useWritesOn } from "@/hooks/useWritesOn";
import { Card, ChoiceRow, groupClass, SectionLabel } from "@/features/ipv6/rows";
import { toastFirstFieldError } from "@/lib/forms";
import { ConfirmDialog, FormDialog } from "./dialogs";
import {
  ClientSettingsRows,
  RemoveClientCard,
  type SettingsHandlers,
  PriorityRow,
} from "./ClientSettingsRows";
import { ReservationDialog, type ReservationTarget } from "./ReservationDialog";
import {
  useAddReservation,
  useBlock,
  useClientAccess,
  useClientDetail,
  useClientMeta,
  useEditReservation,
  useRemoveClient,
  useRemoveReservation,
  useRename,
  useSaveMeta,
  useSetIsolation,
  useSetLink,
  useSetMesh,
  useSetPriority,
  useSetType,
  useUnblock,
} from "./useClientActions";

const renameFormSchema = z.object({ name: clientNameSchema });

function RenameForm(p: { current: string; onSubmit: (name: string) => void }) {
  const f = useForm({
    resolver: zodResolver(renameFormSchema),
    defaultValues: { name: p.current },
  });
  return (
    <form
      onSubmit={f.handleSubmit((v) => p.onSubmit(v.name.trim()), toastFirstFieldError)}
      noValidate
    >
      <Field>
        <FieldLabel htmlFor="rename-name">Name on the Deco</FieldLabel>
        <Input id="rename-name" autoComplete="off" {...f.register("name")} />
      </Field>
      <FormFooter>
        <Button type="submit" size="pill" className="w-full">
          Rename
        </Button>
      </FormFooter>
    </form>
  );
}

type MetaFormInput = z.input<typeof deviceMetaFormSchema>;

function MetaForm(p: {
  meta: DeviceMeta | null;
  pending: boolean;
  onSave: (m: DeviceMeta) => void;
}) {
  const f = useForm<MetaFormInput, unknown, DeviceMeta>({
    resolver: zodResolver(deviceMetaFormSchema),
    defaultValues: {
      alias: p.meta?.alias ?? "",
      notes: p.meta?.notes ?? "",
      tags: (p.meta?.tags ?? []).join(", "),
      protected: p.meta?.protected ?? false,
    },
  });
  return (
    <form
      onSubmit={f.handleSubmit(p.onSave, toastFirstFieldError)}
      noValidate
      className="flex flex-col gap-3"
      aria-label="Notes kept in this panel"
    >
      <Field>
        <FieldLabel htmlFor="meta-alias">Alias</FieldLabel>
        <Input
          id="meta-alias"
          autoComplete="off"
          maxLength={META_ALIAS_MAX_CHARS}
          {...f.register("alias")}
        />
      </Field>
      <Field>
        <FieldLabel htmlFor="meta-tags">Tags (comma separated)</FieldLabel>
        <Input id="meta-tags" autoComplete="off" {...f.register("tags")} />
      </Field>
      <Field>
        <FieldLabel htmlFor="meta-notes">Notes</FieldLabel>
        <Textarea
          id="meta-notes"
          rows={3}
          maxLength={META_NOTES_MAX_CHARS}
          {...f.register("notes")}
        />
      </Field>
      <Controller
        control={f.control}
        name="protected"
        render={({ field }) => (
          <div className="flex items-center justify-between gap-4">
            <FieldLabel htmlFor="meta-protected" className="flex-1 font-normal">
              Protected (can't be blocked from the panel)
            </FieldLabel>
            <Switch
              id="meta-protected"
              size="lg"
              checked={field.value}
              onCheckedChange={field.onChange}
            />
          </div>
        )}
      />
      <Button
        type="submit"
        size="pill"
        variant="secondary"
        className="self-start"
        disabled={p.pending}
      >
        Save in this panel
      </Button>
    </form>
  );
}

export type ClientActionHandlers = SettingsHandlers & {
  rename: (name: string) => void;
  block: () => void;
  unblock: () => void;
  reserve: (target: ReservationTarget, ip: string) => void;
  removeReservation: () => void;
  saveMeta: (meta: DeviceMeta) => void;
};

export function ClientActionsView(p: {
  client: ClientView;
  // Each card shows as its own request answers: undefined while it loads, null when it failed.
  detail: ClientDetailView | null | undefined;
  access?: ClientAccessView | null;
  // false: the panel's notes could not be read, so no form (saving a blank one would erase them).
  meta?: DeviceMeta | null | false;
  // Writes on for the Clients area (name, block) and the Address Reservation area.
  writesOn: boolean;
  reservationsOn: boolean;
  pending: boolean;
  on: ClientActionHandlers;
  // Read-only facts, placed above the destructive actions.
  details?: React.ReactNode;
}) {
  const { client, detail, writesOn, reservationsOn, pending, on } = p;
  // The full detail holds both.
  const access = p.access === undefined ? (detail ?? undefined) : (p.access ?? detail);
  const meta = p.meta !== undefined ? p.meta : detail?.meta;
  const [renaming, setRenaming] = useState(false);
  const [blocking, setBlocking] = useState(false);
  const [reserving, setReserving] = useState<ReservationTarget | null>(null);
  const [removing, setRemoving] = useState(false);
  const off = !writesOn;
  // The settings rows' usual height. An online client has two rows more (Mesh Technology,
  // Specified Connection).
  const settingsHeight = client.online ? "min-h-70" : "min-h-42";
  const resOff = !reservationsOn;
  const res = access?.reservation;
  const blockReason = access?.blocked ? null : (access?.blockRefusal?.message ?? null);
  return (
    <div className="flex flex-col gap-3" data-testid="client-actions">
      <SectionLabel>On the Deco</SectionLabel>
      <WritesOffNote area="clients" show={off} />
      <WritesOffNote area="reservations" show={resOff} />
      <Card>
        <ChoiceRow
          label="Name"
          value={client.name}
          disabled={off}
          onClick={() => setRenaming(true)}
        />
        {detail ? (
          // As tall as the skeleton, so nothing below moves when the rows arrive.
          <div className={settingsHeight}>
            <div className={groupClass + " mx-0"}>
              <ClientSettingsRows
                name={client.name}
                settings={detail.settings}
                writesOn={writesOn}
                pending={pending}
                on={on}
              />
              <PriorityRow
                priority={detail.priority}
                writesOn={writesOn}
                pending={pending}
                onSet={on.setPriority}
              />
            </div>
          </div>
        ) : detail === undefined ? (
          <div className={settingsHeight} aria-busy="true">
            {Array.from({ length: client.online ? 5 : 3 }, (_, i) => (
              <div key={i} className="flex h-14 items-center justify-between gap-4 px-4">
                <Skeleton className="h-4 w-32" />
                <Skeleton className="h-4 w-14" />
              </div>
            ))}
          </div>
        ) : null}
        {access ? (
          <Item size="row" className="justify-between gap-4">
            <ItemContent className="min-w-0 gap-0">
              <ItemTitle className="line-clamp-none">Reserved IP address</ItemTitle>
              <ItemDescription className="line-clamp-none tabular-nums">
                {res ? res.ip : "None"}
              </ItemDescription>
            </ItemContent>
            <ItemActions>
              {res ? (
                <>
                  <Button
                    variant="ghost"
                    size="icon-touch"
                    aria-label="Edit reserved IP"
                    disabled={resOff || !access.canEditReservation}
                    onClick={() =>
                      setReserving({
                        kind: "edit",
                        mac: client.mac,
                        name: client.name,
                        ip: res.ip,
                      })
                    }
                  >
                    <Pencil aria-hidden />
                  </Button>
                  <Button
                    variant="ghost"
                    size="icon-touch"
                    className="text-danger"
                    aria-label="Remove reservation"
                    disabled={resOff || !access.canEditReservation}
                    onClick={() => setRemoving(true)}
                  >
                    <Trash2 aria-hidden />
                  </Button>
                </>
              ) : (
                <Button
                  variant="secondary"
                  disabled={resOff || !access.canAddReservation}
                  className="h-11"
                  onClick={() =>
                    setReserving({
                      kind: "add",
                      fixed: { mac: client.mac, name: client.name, ip: client.ip },
                    })
                  }
                >
                  <Plus aria-hidden /> Reserve
                </Button>
              )}
            </ItemActions>
          </Item>
        ) : access === undefined ? (
          <Skeleton className="h-14 w-full rounded-none" aria-busy="true" />
        ) : null}
      </Card>

      <SectionLabel>Only in this panel</SectionLabel>
      {meta === false ? null : meta === undefined ? (
        <Skeleton className="h-104 w-full" />
      ) : (
        <MetaForm key={client.mac} meta={meta} pending={pending} onSave={on.saveMeta} />
      )}

      {p.details}

      {/* Destructive actions last, well apart from everything else. */}
      <div className="mt-8 flex flex-col gap-3 border-t border-line pt-2">
        {access ? (
          <Card>
            <Item size="row" className="justify-between gap-4">
              <ItemContent className="min-w-0 gap-0">
                <ItemTitle className="line-clamp-none">
                  {access.blocked ? "Blocked" : "Block this device"}
                </ItemTitle>
                {blockReason ? (
                  <ItemDescription className="line-clamp-none" data-testid="block-reason">
                    {blockReason}
                  </ItemDescription>
                ) : null}
              </ItemContent>
              <ItemActions>
                {access.blocked ? (
                  <Button
                    variant="secondary"
                    className="h-11"
                    disabled={off || pending}
                    onClick={on.unblock}
                  >
                    Unblock
                  </Button>
                ) : (
                  <Button
                    variant="destructive"
                    className="h-11"
                    disabled={off || !access.canBlock || pending}
                    onClick={() => setBlocking(true)}
                  >
                    <Ban aria-hidden /> Block
                  </Button>
                )}
              </ItemActions>
            </Item>
          </Card>
        ) : access === undefined ? (
          <Skeleton className="h-14 w-full" />
        ) : null}
        {detail?.settings.remove ? (
          <RemoveClientCard
            name={client.name}
            remove={detail.settings.remove}
            writesOn={writesOn}
            pending={pending}
            onRemove={on.remove}
          />
        ) : detail === undefined && !client.online ? (
          <Skeleton className="h-19 w-full" />
        ) : null}
      </div>

      <FormDialog open={renaming} onOpenChange={setRenaming} title="Rename on the Deco">
        {renaming ? (
          <RenameForm
            current={client.name}
            onSubmit={(name) => {
              setRenaming(false);
              on.rename(name);
            }}
          />
        ) : null}
      </FormDialog>
      <ConfirmDialog
        open={blocking}
        onOpenChange={setBlocking}
        title={`Block ${client.name}?`}
        description={
          <p>
            It will be disconnected now and cannot join the network again until you unblock it in
            the block list.
          </p>
        }
        confirmLabel="Block"
        danger
        pending={pending}
        onConfirm={() => {
          setBlocking(false);
          on.block();
        }}
      />
      <ConfirmDialog
        open={removing}
        onOpenChange={setRemoving}
        title="Remove this reservation?"
        description={<p>{client.name} may get a different IP address next time it connects.</p>}
        confirmLabel="Remove"
        danger
        pending={pending}
        onConfirm={() => {
          setRemoving(false);
          on.removeReservation();
        }}
      />
      <ReservationDialog
        target={reserving}
        onClose={() => setReserving(null)}
        pending={pending}
        onSubmit={(t, v) => on.reserve(t, v.ip)}
      />
    </div>
  );
}

// Fetches the detail extras and wires the actions to the gated write routes.
export function ClientActions({
  client,
  details,
}: {
  client: ClientView;
  details?: React.ReactNode;
}) {
  const writesOn = useWritesOn("clients");
  const reservationsOn = useWritesOn("reservations");
  // Fetched in this order, and the server sends the newest request's reads first: Block and
  // Address Reservation need fewer reads, so they are asked for last and come first.
  const full = useClientDetail(client.mac);
  const access = useClientAccess(client.mac);
  const stored = useClientMeta(client.mac);
  const rename = useRename();
  const block = useBlock();
  const unblock = useUnblock();
  const add = useAddReservation();
  const edit = useEditReservation();
  const remove = useRemoveReservation();
  const meta = useSaveMeta(client.mac);
  const type = useSetType();
  const mesh = useSetMesh();
  const isolation = useSetIsolation();
  const link = useSetLink();
  const priority = useSetPriority();
  const drop = useRemoveClient();
  const pending = [
    rename,
    block,
    unblock,
    add,
    edit,
    remove,
    meta,
    type,
    mesh,
    isolation,
    link,
    priority,
    drop,
  ].some((m) => m.isPending);
  // null: failed with nothing to show.
  const of = <T,>(q: { data?: T; isPending: boolean }) =>
    q.data ?? (q.isPending ? undefined : null);
  const { mac } = client;
  return (
    <ClientActionsView
      details={details}
      client={client}
      detail={of(full)}
      access={of(access)}
      meta={stored.data ?? (stored.isPending ? undefined : false)}
      writesOn={writesOn}
      reservationsOn={reservationsOn}
      pending={pending}
      on={{
        rename: (name) => rename.mutate({ mac, name }),
        block: () => block.mutate({ mac }),
        unblock: () => unblock.mutate({ mac }),
        reserve: (t, ip) => (t.kind === "edit" ? edit : add).mutate({ mac, ip }),
        removeReservation: () => remove.mutate({ mac }),
        saveMeta: (m) => meta.mutate(m),
        setType: (v) => type.mutate({ mac, type: v }),
        setMesh: (enabled) => mesh.mutate({ mac, enabled }),
        setIsolation: (enabled) => isolation.mutate({ mac, enabled }),
        setLink: (v) => link.mutate({ mac, ...v }),
        setPriority: (seconds) => priority.mutate({ mac, seconds }),
        remove: () => drop.mutate({ mac }),
      }}
    />
  );
}
