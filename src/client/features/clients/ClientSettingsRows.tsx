// Device type, Mesh Technology, Device Isolation and Specified Connection of one client, as
// rows of the "On the Deco" card, and removing an offline one. The server says what may be
// changed and why not (settings.ts).

import { zodResolver } from "@hookform/resolvers/zod";
import {
  CLIENT_TYPE_WIRE,
  LINK_BAND_LABELS,
  LINK_UNTRIED_REASON,
  PIN_CONFIRM,
  linkPriorityRequestSchema,
  PRIORITY_CHOICES,
  PRIORITY_TESTED_SECONDS,
  PRIORITY_UNTESTED,
  type ClientDetailView,
  type ClientSettings,
  type LinkPriorityRequest,
  type LinkBand,
} from "@shared/schemas/clients";
import { Link as RouterLink } from "@tanstack/react-router";
import { TriangleAlert } from "lucide-react";
import { useState } from "react";
import { Controller, useForm } from "react-hook-form";
import { TypedConfirmDialog } from "@/components/TypedConfirmDialog";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { FormFooter } from "@/components/FormFooter";
import { Item, ItemActions, ItemContent, ItemDescription, ItemTitle } from "@/components/ui/item";
import { OptionPicker, RadioList } from "@/features/ipv6/OptionPicker";
import { Card, ChoiceRow, SwitchRow } from "@/features/ipv6/rows";
import { toastFirstFieldError } from "@/lib/forms";
import { ConfirmDialog, FormDialog } from "./dialogs";

// The app's names for its own picker values.
export const WIRE_TYPE_LABELS: Record<string, string> = {
  phone: "Phone",
  pc: "PC",
  laptop: "Laptop",
  tablet: "Tablet",
  entertainment: "Entertainment",
  printer: "Printer",
  iot_device: "Smart device",
  other: "Other",
  tv: "TV",
};

export type SettingsHandlers = {
  setType: (type: (typeof CLIENT_TYPE_WIRE)[number]) => void;
  setMesh: (enabled: boolean) => void;
  setIsolation: (enabled: boolean) => void;
  setLink: (link: LinkPriorityRequest) => void;
  remove: () => void;
  setPriority: (seconds: PrioritySeconds) => void;
};

// Isolating anything else (a NAS shows as "other") gets an extra warning.
const PERSONAL_TYPES = ["phone", "pc", "laptop", "tablet"];

type Link = NonNullable<ClientSettings["link"]>;
const AUTO = "auto";

export function linkText(link: Pick<Link, "node" | "band" | "nodes">): string {
  if (!link.node && !link.band) return "Auto";
  const node = link.node ? (link.nodes.find((n) => n.id === link.node)?.name ?? "A Deco") : null;
  return [node, link.band ? LINK_BAND_LABELS[link.band] : null].filter(Boolean).join(" · ");
}

function LinkForm(p: { link: Link; onSubmit: (v: LinkPriorityRequest) => void }) {
  const f = useForm<LinkPriorityRequest>({
    resolver: zodResolver(linkPriorityRequestSchema),
    defaultValues: { node: p.link.node, band: p.link.band },
  });
  // Pinning needs `writable`; Auto only needs the change itself to be allowed.
  const pinOff = !p.link.writable.ok;
  const why = p.link.writable.reason ?? undefined;
  // Only the Deco and band in use have been tried, and only together: picking either one picks
  // both, and Auto puts both back.
  const at = p.link.current;
  const pick = (v: string) => {
    const pin = v === AUTO ? null : at;
    f.setValue("node", pin?.node ?? null, { shouldDirty: true });
    f.setValue("band", pin?.band ?? null, { shouldDirty: true });
  };
  return (
    <form
      className="flex flex-col gap-3"
      noValidate
      onSubmit={f.handleSubmit(p.onSubmit, toastFirstFieldError)}
    >
      <Alert>
        <TriangleAlert aria-hidden />
        <AlertDescription>
          A pinned device connects only to the Deco and band you pick. If they are unavailable it
          can't join Wi-Fi at all.
        </AlertDescription>
      </Alert>
      <p className="text-[13px] text-ink-muted">{pinOff ? why : LINK_UNTRIED_REASON}</p>
      <Controller
        control={f.control}
        name="node"
        render={({ field }) => (
          <div>
            <h3 className="text-[13px] font-semibold text-ink-muted">Preferred Deco</h3>
            <RadioList
              label="Preferred Deco"
              value={field.value ?? AUTO}
              options={[
                { value: AUTO, label: "Auto" },
                ...p.link.nodes.map((n) => ({
                  value: n.id,
                  label: n.name,
                  disabled: pinOff || n.id !== at?.node,
                })),
              ]}
              onSelect={pick}
            />
          </div>
        )}
      />
      <Controller
        control={f.control}
        name="band"
        render={({ field }) => (
          <div>
            <h3 className="text-[13px] font-semibold text-ink-muted">Preferred band</h3>
            <RadioList<LinkBand | typeof AUTO>
              label="Preferred band"
              value={field.value ?? AUTO}
              options={[
                { value: AUTO, label: "Auto" },
                ...p.link.bands.map((b) => ({
                  value: b,
                  label: LINK_BAND_LABELS[b],
                  disabled: pinOff || b !== at?.band,
                })),
              ]}
              onSelect={pick}
            />
          </div>
        )}
      />
      <FormFooter>
        <Button
          type="submit"
          size="pill"
          className="w-full sm:w-auto"
          disabled={!f.formState.isDirty}
        >
          Save
        </Button>
      </FormFooter>
    </form>
  );
}

function ReadOnlyRow(p: { label: string; value: string; reason: string | null }) {
  return (
    <Item size="row" className="justify-between gap-4 text-ink-muted">
      <ItemContent className="min-w-0 gap-0">
        <ItemTitle className="line-clamp-none text-base">{p.label}</ItemTitle>
        {p.reason ? (
          <ItemDescription className="line-clamp-none text-[13px]">{p.reason}</ItemDescription>
        ) : null}
      </ItemContent>
      <ItemActions className="text-sm">{p.value}</ItemActions>
    </Item>
  );
}

export function ClientSettingsRows(p: {
  name: string;
  settings: ClientSettings;
  writesOn: boolean;
  pending: boolean;
  on: SettingsHandlers;
}) {
  const { type, mesh, isolation, link } = p.settings;
  const [picking, setPicking] = useState(false);
  const [isolating, setIsolating] = useState<boolean | null>(null);
  const [linking, setLinking] = useState(false);
  const [pin, setPin] = useState<LinkPriorityRequest | null>(null);
  // While writes are off the note above the card says so; otherwise the server's reason shows.
  const off = !p.writesOn || p.pending;
  const typeLabel = type.value ? (WIRE_TYPE_LABELS[type.value] ?? type.value) : "Unknown";
  return (
    <>
      {type.writable.ok && !off ? (
        <ChoiceRow label="Device type" value={typeLabel} onClick={() => setPicking(true)} />
      ) : (
        <ReadOnlyRow label="Device type" value={typeLabel} reason={type.writable.reason} />
      )}
      {mesh ? (
        <SwitchRow
          label="Mesh Technology"
          helper={mesh.writable.reason ?? "Lets this device roam between Decos."}
          checked={mesh.enabled}
          disabled={off || !mesh.writable.ok}
          onChange={p.on.setMesh}
        />
      ) : null}
      {isolation ? (
        <SwitchRow
          label="Device Isolation"
          helper={
            isolation.writable.reason ??
            "Keeps it away from your other devices while Device Isolation is on."
          }
          checked={isolation.enabled}
          disabled={off || !isolation.writable.ok}
          onChange={setIsolating}
        />
      ) : null}
      {link ? (
        !off && (link.writable.ok || (link.auto.ok && (link.node || link.band))) ? (
          <ChoiceRow
            label="Specified Connection"
            value={linkText(link)}
            onClick={() => setLinking(true)}
          />
        ) : (
          <ReadOnlyRow
            label="Specified Connection"
            value={linkText(link)}
            reason={link.writable.reason}
          />
        )
      ) : null}

      <OptionPicker
        open={picking}
        onOpenChange={setPicking}
        title="Device type"
        value={type.value ?? ""}
        options={CLIENT_TYPE_WIRE.map((v) => ({ value: v as string, label: WIRE_TYPE_LABELS[v]! }))}
        onSelect={(v) => {
          if (v !== type.value) p.on.setType(v as (typeof CLIENT_TYPE_WIRE)[number]);
        }}
      />
      <ConfirmDialog
        open={isolating !== null}
        onOpenChange={(open) => !open && setIsolating(null)}
        title={isolating ? `Isolate ${p.name}?` : `Stop isolating ${p.name}?`}
        description={
          isolating ? (
            <div className="flex flex-col gap-3">
              <p>
                It keeps internet access but can't reach other devices at home (NAS, printers, this
                panel), nor they it.
              </p>
              {PERSONAL_TYPES.includes(type.value ?? "") ? null : (
                <Alert>
                  <AlertDescription>
                    This may not be a phone or computer. If other devices rely on it, such as a NAS
                    or a printer, they will lose it.
                  </AlertDescription>
                </Alert>
              )}
            </div>
          ) : (
            <p>It can reach your other devices again.</p>
          )
        }
        confirmLabel={isolating ? "Isolate" : "Stop isolating"}
        pending={p.pending}
        onConfirm={() => {
          p.on.setIsolation(isolating!);
          setIsolating(null);
        }}
      />
      {link ? (
        <FormDialog open={linking} onOpenChange={setLinking} title="Specified Connection">
          {linking ? (
            <LinkForm
              link={link}
              onSubmit={(v) => {
                setLinking(false);
                if (v.node || v.band) setPin(v);
                else p.on.setLink(v);
              }}
            />
          ) : null}
        </FormDialog>
      ) : null}
      {link && pin ? (
        <TypedConfirmDialog
          open
          onOpenChange={(open) => !open && setPin(null)}
          title={`Pin ${p.name}?`}
          description={
            <p>
              It will connect only to {linkText({ ...pin, nodes: link.nodes })} and may disconnect
              now. If that is unavailable it can't join Wi-Fi until you set it back to Auto.
            </p>
          }
          expected={PIN_CONFIRM}
          confirmLabel="Pin"
          pending={p.pending}
          onConfirm={(confirm) => {
            p.on.setLink({ ...pin, confirm });
            setPin(null);
          }}
        />
      ) : null}
    </>
  );
}

// remain_time is seconds; -1 is Always, and 0 on a device still marked on has run out.
export const priorityText = (p: { enabled: boolean; remainTime: number | null }) =>
  !p.enabled || p.remainTime === 0
    ? "Off"
    : p.remainTime !== null && p.remainTime > 0
      ? `${Math.ceil(p.remainTime / 60)} min left`
      : "Always";

export type PrioritySeconds = (typeof PRIORITY_CHOICES)[number]["seconds"] | null;

export function PriorityRow(p: {
  priority: ClientDetailView["priority"];
  writesOn: boolean;
  pending: boolean;
  onSet: (seconds: PrioritySeconds) => void;
}) {
  const [picking, setPicking] = useState(false);
  const { priority } = p;
  const { writable, off } = priority;
  const canSet = p.writesOn && writable.ok;
  const canStop = p.writesOn && off.ok && priority.enabled;
  const value = priorityText(priority);
  const options = [
    ...(priority.enabled ? [{ value: "off", label: "Off" }] : []),
    ...(canSet
      ? PRIORITY_CHOICES.map((c) => ({
          value: `${c.seconds}`,
          label: c.label,
          ...(c.seconds !== PRIORITY_TESTED_SECONDS && { disabled: true, hint: PRIORITY_UNTESTED }),
        }))
      : []),
  ];
  return (
    <>
      {(canSet || canStop) && !p.pending ? (
        <ChoiceRow label="High Priority" value={value} onClick={() => setPicking(true)} />
      ) : (
        <ReadOnlyRow label="High Priority" value={value} reason={writable.reason} />
      )}
      <Item size="row">
        <ItemDescription className="line-clamp-none text-[13px]">
          The panel can set only 1 hour. If you renamed this device, check its name afterwards.
        </ItemDescription>
      </Item>
      {/* Always there, so the card keeps its height whether QoS is ready or not. */}
      <Item size="row" className="justify-between gap-4">
        <ItemContent className="min-w-0 gap-0">
          <ItemDescription className="line-clamp-none text-[13px]">
            High Priority works only with QoS on and a bandwidth set.{" "}
            {priority.qosReady === false
              ? "Turn QoS on in the Deco app."
              : priority.qosReady
                ? "QoS is ready on this Deco."
                : "Check that QoS is on."}
          </ItemDescription>
        </ItemContent>
        <ItemActions>
          <Button
            variant="secondary"
            size="pill"
            nativeButton={false}
            render={<RouterLink to="/more/qos" />}
          >
            Open QoS
          </Button>
        </ItemActions>
      </Item>

      <OptionPicker
        open={picking}
        onOpenChange={setPicking}
        title="High Priority"
        value={
          priority.enabled && priority.remainTime === -1 ? "-1" : priority.enabled ? "" : "off"
        }
        options={options}
        onSelect={(v) => p.onSet(v === "off" ? null : (Number(v) as PrioritySeconds))}
      />
    </>
  );
}

export function RemoveClientCard(p: {
  name: string;
  remove: NonNullable<ClientSettings["remove"]>;
  writesOn: boolean;
  pending: boolean;
  onRemove: () => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <Card className="min-h-19 justify-center">
      <Item size="row" className="justify-between gap-4">
        <ItemContent className="min-w-0 gap-0">
          <ItemTitle className="line-clamp-none text-base">Remove offline device</ItemTitle>
          <ItemDescription className="line-clamp-none text-[13px] text-ink-muted">
            {p.remove.reason ?? "Takes it off the Deco's list. This can't be undone."}
          </ItemDescription>
        </ItemContent>
        <ItemActions>
          <Button
            variant="outline"
            size="pill"
            className="text-danger"
            disabled={!p.writesOn || !p.remove.ok || p.pending}
            onClick={() => setOpen(true)}
          >
            Remove
          </Button>
        </ItemActions>
      </Item>
      <ConfirmDialog
        open={open}
        onOpenChange={setOpen}
        title={`Remove ${p.name}?`}
        description={
          <p>
            This can't be undone. Its name, type and settings on the Deco are lost. If it connects
            again it is listed as a new device.
          </p>
        }
        confirmLabel="Remove"
        danger
        pending={p.pending}
        onConfirm={() => {
          setOpen(false);
          p.onRemove();
        }}
      />
    </Card>
  );
}
