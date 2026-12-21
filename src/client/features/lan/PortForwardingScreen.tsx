import { zodResolver } from "@hookform/resolvers/zod";
import {
  PF_PROTOCOLS,
  PF_PROTOCOL_LABELS,
  pfFieldsSchema,
  type PfFields,
  type PfProtocol,
  type PortForwardingView,
} from "@shared/schemas/portForwarding";
import { Pencil, Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import { useForm } from "react-hook-form";
import { Button } from "@/components/ui/button";
import { DialogFooter } from "@/components/ui/dialog";
import { Empty, EmptyDescription } from "@/components/ui/empty";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Item, ItemActions, ItemContent, ItemDescription, ItemTitle } from "@/components/ui/item";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { ConfirmDialog, FormDialog } from "@/features/clients/dialogs";
import { Shell } from "@/features/wan/AdvancedScreens";
import { Card } from "@/features/ipv6/rows";
import { toastFirstFieldError } from "@/lib/forms";
import {
  useAddPortForward,
  useEditPortForward,
  usePortForwarding,
  useRemovePortForward,
} from "./useLan";

type Rule = PortForwardingView["rules"][number];
type Target = { kind: "add" } | { kind: "edit"; rule: Rule };

const asProtocol = (p: string): PfProtocol =>
  (PF_PROTOCOLS as readonly string[]).includes(p) ? (p as PfProtocol) : "all";

function RuleForm(p: {
  target: Target;
  lan: PortForwardingView["lan"];
  pending: boolean;
  onSubmit: (v: PfFields) => void;
}) {
  const r = p.target.kind === "edit" ? p.target.rule : null;
  const f = useForm<PfFields>({
    resolver: zodResolver(pfFieldsSchema),
    defaultValues: {
      name: r?.name ?? "",
      protocol: r ? asProtocol(r.protocol) : "tcp",
      externalPort: r?.externalPort ?? "",
      internalIp: r?.internalIp ?? "",
      internalPort: r?.internalPort ?? "",
    },
  });
  return (
    <form onSubmit={f.handleSubmit(p.onSubmit, toastFirstFieldError)} noValidate>
      <FieldGroup className="gap-3">
        <Field>
          <FieldLabel htmlFor="pf-name">Service name</FieldLabel>
          <Input id="pf-name" className="h-11" autoComplete="off" {...f.register("name")} />
        </Field>
        <Field>
          <FieldLabel htmlFor="pf-protocol">Protocol</FieldLabel>
          <NativeSelect
            id="pf-protocol"
            className="w-full [&_select]:h-11"
            {...f.register("protocol")}
          >
            {PF_PROTOCOLS.map((x) => (
              <NativeSelectOption key={x} value={x}>
                {PF_PROTOCOL_LABELS[x]}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </Field>
        <Field>
          <FieldLabel htmlFor="pf-ext">External port</FieldLabel>
          <Input
            id="pf-ext"
            className="h-11"
            inputMode="numeric"
            autoComplete="off"
            placeholder="8080 or 8000-8010"
            {...f.register("externalPort")}
          />
        </Field>
        <Field>
          <FieldLabel htmlFor="pf-ip">Internal IP address</FieldLabel>
          <Input
            id="pf-ip"
            className="h-11"
            inputMode="decimal"
            autoComplete="off"
            spellCheck={false}
            placeholder="192.168.68.50"
            {...f.register("internalIp")}
          />
        </Field>
        <Field>
          <FieldLabel htmlFor="pf-int">Internal port</FieldLabel>
          <Input
            id="pf-int"
            className="h-11"
            inputMode="numeric"
            autoComplete="off"
            placeholder="Same as external"
            {...f.register("internalPort")}
          />
          <FieldDescription className="min-h-5">
            {p.lan ? `The home network is ${p.lan.ip} / ${p.lan.mask}.` : ""}
          </FieldDescription>
        </Field>
      </FieldGroup>
      <DialogFooter>
        <Button type="submit" size="pill" className="w-full sm:w-auto" disabled={p.pending}>
          {r ? "Save" : "Add"}
        </Button>
      </DialogFooter>
    </form>
  );
}

export function RuleList(p: {
  view: PortForwardingView;
  writesOn: boolean;
  pending: boolean;
  onAdd: () => void;
  onEdit: (r: Rule) => void;
  onRemove: (r: Rule) => void;
}) {
  const full = p.view.rules.length >= p.view.maxCount;
  return (
    <section aria-label="Port forwarding rules" className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-2 px-1">
        <h2 className="text-[13px] font-semibold text-ink-muted">
          Rules ({p.view.rules.length} of {p.view.maxCount})
        </h2>
        <Button
          variant="secondary"
          size="pill"
          disabled={!p.writesOn || full || p.pending}
          onClick={p.onAdd}
        >
          <Plus aria-hidden /> Add
        </Button>
      </div>
      <Card>
        {p.view.rules.length === 0 && (
          <Empty>
            <EmptyDescription>No port forwarding rules.</EmptyDescription>
          </Empty>
        )}
        {p.view.rules.map((r) => {
          const locked = !p.writesOn || p.pending;
          const name = r.name || "Unnamed rule";
          return (
            <Item key={r.id} size="row">
              <ItemContent className="min-w-0 gap-0">
                <ItemTitle className="w-full text-base">{name}</ItemTitle>
                <ItemDescription className="line-clamp-none text-ink-muted tabular-nums break-all">
                  {(PF_PROTOCOL_LABELS as Record<string, string>)[r.protocol] ?? r.protocol} port{" "}
                  {r.externalPort} to {r.internalIp}:{r.internalPort}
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
    </section>
  );
}

export function PortForwardingScreen() {
  const q = usePortForwarding();
  const add = useAddPortForward();
  const edit = useEditPortForward();
  const remove = useRemovePortForward();
  const [target, setTarget] = useState<Target | null>(null);
  const [removing, setRemoving] = useState<Rule | null>(null);
  const pending = add.isPending || edit.isPending || remove.isPending;
  return (
    <Shell title="Port Forwarding" area="nat" q={q} backTo="/more/nat-forwarding">
      {(writesOn) =>
        q.data ? (
          <>
            <RuleList
              view={q.data}
              writesOn={writesOn}
              pending={pending}
              onAdd={() => setTarget({ kind: "add" })}
              onEdit={(rule) => setTarget({ kind: "edit", rule })}
              onRemove={setRemoving}
            />
            <FormDialog
              open={target !== null}
              onOpenChange={(o) => !o && setTarget(null)}
              title={target?.kind === "edit" ? "Edit rule" : "Add a rule"}
              description="Sends traffic from the internet on this port to a device on your network."
            >
              {target ? (
                <RuleForm
                  key={target.kind === "edit" ? `e:${target.rule.id}` : "add"}
                  target={target}
                  lan={q.data.lan}
                  pending={pending}
                  onSubmit={(v) => {
                    if (target.kind === "edit") edit.mutate({ ...v, id: target.rule.id });
                    else add.mutate(v);
                    setTarget(null);
                  }}
                />
              ) : null}
            </FormDialog>
            <ConfirmDialog
              open={removing !== null}
              onOpenChange={(o) => !o && setRemoving(null)}
              title="Remove this rule?"
              description={
                <p>
                  {removing?.name || "This rule"} will stop forwarding port {removing?.externalPort}
                  .
                </p>
              }
              confirmLabel="Remove"
              danger
              pending={pending}
              onConfirm={() => {
                if (removing) remove.mutate({ id: removing.id });
                setRemoving(null);
              }}
            />
          </>
        ) : null
      }
    </Shell>
  );
}
