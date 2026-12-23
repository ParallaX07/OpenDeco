import { zodResolver } from "@hookform/resolvers/zod";
import {
  isPrivateDestination,
  ROUTE_CONFIRM,
  routeFieldsSchema,
  type RouteFields,
  type StaticRoutesView,
} from "@shared/schemas/staticRoutes";
import { Pencil, Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import { useForm } from "react-hook-form";
import { Button } from "@/components/ui/button";
import { FormFooter } from "@/components/FormFooter";
import { TypedConfirmDialog } from "@/components/TypedConfirmDialog";
import { Empty, EmptyDescription } from "@/components/ui/empty";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Item, ItemActions, ItemContent, ItemDescription, ItemTitle } from "@/components/ui/item";
import { ConfirmDialog, FormDialog } from "@/features/clients/dialogs";
import { Card, SectionLabel } from "@/features/ipv6/rows";
import { Shell } from "@/features/wan/AdvancedScreens";
import { toastFirstFieldError } from "@/lib/forms";
import { useAddRoute, useEditRoute, useRemoveRoute, useStaticRoutes } from "./useLan";

type Route = StaticRoutesView["routes"][number];
// `draft` restores what was typed when the confirmation is cancelled.
type Target = ({ kind: "add" } | { kind: "edit"; route: Route }) & { draft?: RouteFields };

const FIELDS: { name: keyof RouteFields; label: string; placeholder: string }[] = [
  { name: "name", label: "Name", placeholder: "Office network" },
  { name: "ip", label: "Destination network", placeholder: "10.0.0.0" },
  { name: "mask", label: "Subnet mask", placeholder: "255.255.255.0" },
  { name: "gateway", label: "Gateway", placeholder: "192.168.68.2" },
];

function RouteForm(p: {
  target: Target;
  lan: StaticRoutesView["lan"];
  pending: boolean;
  onSubmit: (v: RouteFields) => void;
}) {
  const r = p.target.kind === "edit" ? p.target.route : null;
  const f = useForm<RouteFields>({
    resolver: zodResolver(routeFieldsSchema),
    defaultValues: p.target.draft ?? {
      name: r?.name ?? "",
      ip: r?.ip ?? "",
      mask: r?.mask ?? "",
      gateway: r?.gateway ?? "",
    },
  });
  return (
    <form onSubmit={f.handleSubmit(p.onSubmit, toastFirstFieldError)} noValidate>
      <FieldGroup className="gap-3">
        {FIELDS.map((x, i) => (
          <Field key={x.name}>
            <FieldLabel htmlFor={`rt-${x.name}`}>{x.label}</FieldLabel>
            <Input
              id={`rt-${x.name}`}
              className="h-11"
              autoComplete="off"
              spellCheck={false}
              inputMode={x.name === "name" ? "text" : "decimal"}
              placeholder={x.placeholder}
              {...f.register(x.name)}
            />
            {i === FIELDS.length - 1 && (
              <FieldDescription className="min-h-5">
                {p.lan ? `The gateway must be on your network (${p.lan.ip} / ${p.lan.mask}).` : ""}
              </FieldDescription>
            )}
          </Field>
        ))}
      </FieldGroup>
      <FormFooter>
        <Button type="submit" size="pill" className="w-full sm:w-auto" disabled={p.pending}>
          {r ? "Save" : "Add"}
        </Button>
      </FormFooter>
    </form>
  );
}

export function RouteList(p: {
  view: StaticRoutesView;
  writesOn: boolean;
  pending: boolean;
  onAdd: () => void;
  onEdit: (r: Route) => void;
  onRemove: (r: Route) => void;
}) {
  const full = p.view.maxCount !== null && p.view.routes.length >= p.view.maxCount;
  return (
    <section aria-label="Static routes" className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-2 px-1">
        <h2 className="text-[13px] font-semibold text-ink-muted">
          Routes ({p.view.routes.length}
          {p.view.maxCount !== null ? ` of ${p.view.maxCount}` : ""})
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
        {p.view.routes.length === 0 && (
          <Empty>
            <EmptyDescription>No static routes.</EmptyDescription>
          </Empty>
        )}
        {p.view.routes.map((r) => {
          const locked = !p.writesOn || p.pending;
          const name = r.name || "Unnamed route";
          return (
            <Item key={r.id} size="row">
              <ItemContent className="min-w-0 gap-0">
                <ItemTitle className="w-full text-base">{name}</ItemTitle>
                <ItemDescription className="line-clamp-none text-ink-muted tabular-nums break-all">
                  {r.ip} / {r.mask} via {r.gateway}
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

export function StaticRoutingScreen() {
  const q = useStaticRoutes();
  const add = useAddRoute();
  const edit = useEditRoute();
  const remove = useRemoveRoute();
  const [target, setTarget] = useState<Target | null>(null);
  const [removing, setRemoving] = useState<Route | null>(null);
  // A route to a public network, waiting for the typed word.
  const [risky, setRisky] = useState<{ target: Target; values: RouteFields } | null>(null);
  const pending = add.isPending || edit.isPending || remove.isPending;
  const save = (t: Target, v: RouteFields, confirm?: string) => {
    if (t.kind === "edit") edit.mutate({ ...v, id: t.route.id, confirm });
    else add.mutate({ ...v, confirm });
  };
  return (
    <Shell title="Static Routing" area="routes" q={q} backTo="/more/advanced">
      {(writesOn) =>
        q.data ? (
          <>
            <RouteList
              view={q.data}
              writesOn={writesOn}
              pending={pending}
              onAdd={() => setTarget({ kind: "add" })}
              onEdit={(route) => setTarget({ kind: "edit", route })}
              onRemove={setRemoving}
            />
            {q.data.system && q.data.system.length > 0 && (
              <section aria-label="System routes" className="flex flex-col gap-2">
                <SectionLabel>System routes (read-only)</SectionLabel>
                <Card>
                  {q.data.system.map((s) => (
                    <Item key={`${s.ip}/${s.mask}/${s.gateway}`} size="row">
                      <ItemContent className="min-w-0 gap-0">
                        <ItemTitle className="w-full text-base tabular-nums">
                          {s.ip} / {s.mask}
                        </ItemTitle>
                        <ItemDescription className="line-clamp-none text-ink-muted tabular-nums">
                          via {s.gateway} on {s.interface}
                        </ItemDescription>
                      </ItemContent>
                    </Item>
                  ))}
                </Card>
              </section>
            )}
            <FormDialog
              open={target !== null}
              onOpenChange={(o) => !o && setTarget(null)}
              title={target?.kind === "edit" ? "Edit route" : "Add a route"}
              description="Sends traffic for another network to a gateway on your network."
            >
              {target ? (
                <RouteForm
                  key={target.kind === "edit" ? `e:${target.route.id}` : "add"}
                  target={target}
                  lan={q.data.lan}
                  pending={pending}
                  onSubmit={(v) => {
                    if (isPrivateDestination(v.ip, v.mask)) save(target, v);
                    else setRisky({ target, values: v });
                    setTarget(null);
                  }}
                />
              ) : null}
            </FormDialog>
            {/* Mounted per request, so the typed word never carries over. */}
            {risky && (
              <TypedConfirmDialog
                open
                onOpenChange={(o) => {
                  if (o) return;
                  setTarget({ ...risky.target, draft: risky.values });
                  setRisky(null);
                }}
                title="Route internet addresses?"
                description={
                  <p>
                    Traffic to {risky.values.ip} / {risky.values.mask} will go through{" "}
                    {risky.values.gateway}. A wrong gateway cuts those addresses off until the route
                    is removed.
                  </p>
                }
                expected={ROUTE_CONFIRM}
                confirmLabel="Save route"
                pending={pending}
                onConfirm={(typed) => {
                  save(risky.target, risky.values, typed);
                  setRisky(null);
                }}
              />
            )}
            <ConfirmDialog
              open={removing !== null}
              onOpenChange={(o) => !o && setRemoving(null)}
              title="Remove this route?"
              description={<p>Traffic for {removing?.ip} will no longer go through its gateway.</p>}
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
