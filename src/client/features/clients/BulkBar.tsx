import { zodResolver } from "@hookform/resolvers/zod";
import { BULK_CLIENT_MAX } from "@shared/cadence";
import {
  bulkRenameItemSchema,
  bulkReserveItemSchema,
  type BulkRequest,
} from "@shared/schemas/bulk";
import type { ClientView } from "@shared/schemas/clients";
import { useState } from "react";
import { useForm, type FieldErrors } from "react-hook-form";
import { toast } from "sonner";
import { z } from "zod";
import { Button } from "@/components/ui/button";
import { DialogFooter } from "@/components/ui/dialog";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { useWritesOn } from "@/hooks/useWritesOn";
import { toastFirstFieldError } from "@/lib/forms";
import { writesOffText } from "@/components/WritesOffNote";
import { ConfirmDialog, FormDialog } from "./dialogs";
import { estimate, useBulk, useStartBulk } from "./useBulk";
import { useBlocked, useReservations } from "./useClientActions";

const renameForm = z.object({ items: z.array(bulkRenameItemSchema) });
const reserveForm = z.object({ items: z.array(bulkReserveItemSchema) });

// The first message of the first bad row.
const rowError = (errors: FieldErrors<{ items: { mac: string }[] }>) =>
  toastFirstFieldError((errors.items?.find?.(Boolean) ?? {}) as FieldErrors);

const oneAtATime = (n: number) =>
  `Sent one at a time, ${estimate(n)} in all. It stops at the first failure and tells you which clients were done.`;

function LeftOut(p: { skipped: { client: ClientView; why: string }[] }) {
  if (p.skipped.length === 0) return null;
  return (
    <p className="text-[13px] text-ink-muted">
      Left out: {p.skipped.map((s) => `${s.client.name} (${s.why})`).join(", ")}
    </p>
  );
}

const Rows = ({ children }: { children: React.ReactNode }) => (
  <div className="max-h-[45dvh] overflow-y-auto px-1 py-1">
    <FieldGroup className="gap-3">{children}</FieldGroup>
  </div>
);

export function RenameRows(p: {
  clients: readonly ClientView[];
  onSubmit: (items: { mac: string; name: string }[]) => void;
}) {
  const f = useForm<z.infer<typeof renameForm>>({
    resolver: zodResolver(renameForm),
    defaultValues: { items: p.clients.map((c) => ({ mac: c.mac, name: c.name })) },
  });
  return (
    <form
      noValidate
      className="flex flex-col gap-3"
      onSubmit={f.handleSubmit((v) => {
        const changed = v.items
          .map((item, i) => ({ mac: item.mac, name: item.name.trim(), was: p.clients[i]!.name }))
          .filter((item) => item.name !== item.was)
          .map(({ mac, name }) => ({ mac, name }));
        if (changed.length === 0) return void toast.error("No name was changed");
        p.onSubmit(changed);
      }, rowError)}
    >
      <p className="text-[13px] text-ink-muted">
        Only the names you change are sent. {oneAtATime(p.clients.length)}
      </p>
      <Rows>
        {p.clients.map((c, i) => (
          <Field key={c.mac}>
            <FieldLabel htmlFor={`bulk-name-${i}`}>{c.name}</FieldLabel>
            <Input
              id={`bulk-name-${i}`}
              className="h-11"
              autoComplete="off"
              {...f.register(`items.${i}.name`)}
            />
          </Field>
        ))}
      </Rows>
      <DialogFooter>
        <Button type="submit" size="pill" className="w-full sm:w-auto">
          Rename
        </Button>
      </DialogFooter>
    </form>
  );
}

export function ReserveRows(p: {
  clients: readonly ClientView[];
  onSubmit: (items: { mac: string; ip: string }[]) => void;
}) {
  const f = useForm<z.infer<typeof reserveForm>>({
    resolver: zodResolver(reserveForm),
    defaultValues: { items: p.clients.map((c) => ({ mac: c.mac, ip: c.ip ?? "" })) },
  });
  return (
    <form
      noValidate
      className="flex flex-col gap-3"
      onSubmit={f.handleSubmit((v) => p.onSubmit(v.items), rowError)}
    >
      <p className="text-[13px] text-ink-muted">
        Each starts at the address the client has now. {oneAtATime(p.clients.length)}
      </p>
      <Rows>
        {p.clients.map((c, i) => (
          <Field key={c.mac}>
            <FieldLabel htmlFor={`bulk-ip-${i}`}>{c.name}</FieldLabel>
            <Input
              id={`bulk-ip-${i}`}
              className="h-11 tabular-nums"
              inputMode="decimal"
              autoComplete="off"
              spellCheck={false}
              placeholder="192.168.68.50"
              {...f.register(`items.${i}.ip`)}
            />
          </Field>
        ))}
      </Rows>
      <DialogFooter>
        <Button type="submit" size="pill" className="w-full sm:w-auto">
          Reserve {p.clients.length}
        </Button>
      </DialogFooter>
    </form>
  );
}

// The actions on the picked clients. It sticks to the bottom of the list, above the phone's
// tab bar, so picking never moves the rows.
export function BulkBar(p: { picked: readonly ClientView[]; onDone: () => void }) {
  const clientsOn = useWritesOn("clients");
  const reservationsOn = useWritesOn("reservations");
  const running = useBulk().data?.batch?.state === "running";
  const blocked = useBlocked().data;
  const reservations = useReservations().data;
  const start = useStartBulk();
  const [open, setOpen] = useState<"block" | "rename" | "reserve" | null>(null);

  const split = (why: (c: ClientView) => string | null) => {
    const sent: ClientView[] = [];
    const skipped: { client: ClientView; why: string }[] = [];
    for (const client of p.picked) {
      const reason = why(client);
      if (reason) skipped.push({ client, why: reason });
      else sent.push(client);
    }
    return { sent, skipped };
  };
  const has = (list: readonly { mac: string }[] | undefined, c: ClientView) =>
    list?.some((x) => x.mac.toLowerCase() === c.mac.toLowerCase()) === true;
  const toBlock = split((c) =>
    c.isMe
      ? "this is the device you are using"
      : has(blocked?.clients, c)
        ? "already blocked"
        : null,
  );
  const toReserve = split((c) =>
    has(reservations?.reservations, c) ? "already has a reserved address" : null,
  );

  const send = (req: BulkRequest) => {
    setOpen(null);
    start.mutate(req, { onSuccess: p.onDone });
  };
  const nothing = p.picked.length === 0 || running || start.isPending;
  const note = running
    ? "A bulk action is running."
    : !clientsOn
      ? writesOffText("clients")
      : !reservationsOn
        ? writesOffText("reservations")
        : `Up to ${BULK_CLIENT_MAX} at a time.`;
  return (
    <div
      role="group"
      aria-label="Bulk actions"
      className="sticky bottom-[calc(4.5rem+env(safe-area-inset-bottom))] z-20 flex flex-col gap-2 rounded-2xl border border-line bg-surface p-3 shadow-lg md:bottom-4"
    >
      <p className="flex justify-between gap-2 text-[13px] text-ink-muted">
        <span className="font-semibold text-ink tabular-nums">{p.picked.length} selected</span>
        <span className="truncate">{note}</span>
      </p>
      <div className="grid grid-cols-3 gap-2">
        <Button
          size="pill"
          className="bg-danger text-brand-fg hover:bg-danger/90"
          disabled={nothing || !clientsOn}
          onClick={() => setOpen("block")}
        >
          Block
        </Button>
        <Button
          size="pill"
          variant="secondary"
          disabled={nothing || !clientsOn}
          onClick={() => setOpen("rename")}
        >
          Rename
        </Button>
        <Button
          size="pill"
          variant="secondary"
          disabled={nothing || !reservationsOn}
          onClick={() => setOpen("reserve")}
        >
          Reserve IP
        </Button>
      </div>

      <ConfirmDialog
        open={open === "block"}
        onOpenChange={(o) => !o && setOpen(null)}
        title={`Block ${toBlock.sent.length} ${toBlock.sent.length === 1 ? "client" : "clients"}?`}
        description={
          <div className="flex flex-col gap-2">
            <p>
              They will be disconnected and cannot join the network again until you unblock them in
              the block list.
            </p>
            <ul className="max-h-[30dvh] list-inside list-disc overflow-y-auto text-ink">
              {toBlock.sent.map((c) => (
                <li key={c.mac} className="break-words">
                  {c.name}
                </li>
              ))}
            </ul>
            <LeftOut skipped={toBlock.skipped} />
            <p className="text-[13px] text-ink-muted">{oneAtATime(toBlock.sent.length)}</p>
          </div>
        }
        confirmLabel="Block"
        danger
        pending={toBlock.sent.length === 0}
        onConfirm={() =>
          send({ action: "block", items: toBlock.sent.map((c) => ({ mac: c.mac })) })
        }
      />
      <FormDialog
        open={open === "rename"}
        onOpenChange={(o) => !o && setOpen(null)}
        title="Rename on the Deco"
      >
        {open === "rename" ? (
          <RenameRows clients={p.picked} onSubmit={(items) => send({ action: "rename", items })} />
        ) : null}
      </FormDialog>
      <FormDialog
        open={open === "reserve"}
        onOpenChange={(o) => !o && setOpen(null)}
        title="Reserve IP addresses"
      >
        {open === "reserve" ? (
          <div className="flex flex-col gap-3">
            <LeftOut skipped={toReserve.skipped} />
            {toReserve.sent.length > 0 ? (
              <ReserveRows
                clients={toReserve.sent}
                onSubmit={(items) => send({ action: "reserve", items })}
              />
            ) : null}
          </div>
        ) : null}
      </FormDialog>
    </div>
  );
}
