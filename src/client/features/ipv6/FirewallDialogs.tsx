import { FormFooter } from "@/components/FormFooter";
import { zodResolver } from "@hookform/resolvers/zod";
import {
  FIREWALL_PROTOCOLS,
  IPV6_FIREWALL_CONFIRM,
  firewallRuleSchema,
  type FirewallRule,
  type FirewallView,
  type Ipv6ClientsView,
} from "@shared/schemas/ipv6";
import { canonicalV6, strip64 } from "@shared/ipv6Addr";
import { useEffect, useRef, useState } from "react";
import { Controller, useForm, useWatch } from "react-hook-form";
import { TypedConfirmDialog } from "@/components/TypedConfirmDialog";
import { Button } from "@/components/ui/button";
import { Empty, EmptyDescription } from "@/components/ui/empty";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { TypeIcon } from "@/features/clients/clientUi";
import { FormDialog } from "@/features/clients/dialogs";
import { toastFirstFieldError } from "@/lib/forms";
import { CUSTOM_SERVICE, SERVICE_PRESETS, protocolLabel } from "./firewallPresets";
import { RadioList } from "./OptionPicker";
import { ChoiceRow } from "./rows";

const EMPTY = { ip: "", port: undefined as unknown as number, protocol: "tcp", name: "" } as const;

type Clients = {
  // Undefined until read.
  clients: Ipv6ClientsView["clients"] | undefined;
  clientsFailed: boolean;
};

// "Internal IP -> Select from Clients", as in the app: picking a row fills the address.
function ClientPickerList(p: Clients & { value: string; onSelect: (ip: string) => void }) {
  if (!p.clients) {
    return p.clientsFailed ? (
      <p className="text-ink-muted">
        The list of devices couldn&apos;t be read. You can still type the address.
      </p>
    ) : (
      <div className="flex flex-col gap-2" aria-busy="true">
        {[0, 1, 2].map((i) => (
          <Skeleton key={i} className="h-14 w-full" />
        ))}
      </div>
    );
  }
  if (p.clients.length === 0) {
    return (
      <Empty>
        <EmptyDescription>No connected devices with an IPv6 address.</EmptyDescription>
      </Empty>
    );
  }
  return (
    // The dialog has no height limit of its own, so a long list scrolls here.
    <div className="max-h-[60dvh] overflow-y-auto">
      <RadioList
        label="Internal IP"
        value={p.value}
        onSelect={p.onSelect}
        options={p.clients.map((c) => ({
          value: c.ip,
          label: c.name,
          icon: <TypeIcon type={c.type} className="size-5 shrink-0 text-ink-muted" />,
          hint: <span className="break-all">IP: {c.ip}</span>,
        }))}
      />
    </div>
  );
}

type Rule = FirewallView["rules"][number];

// Only a rule the form can hold: one plain port and a protocol the panel sends.
export const editableRule = (r: Rule): boolean =>
  typeof r.port === "number" && FIREWALL_PROTOCOLS.some((x) => x === r.protocol);

const formRule = (r: Rule): FirewallRule => ({
  name: r.name,
  ip: strip64(r.ip),
  port: r.port as number,
  protocol: r.protocol as FirewallRule["protocol"],
});

// Which parts differ; an address written another way is the same address.
function changes(a: FirewallRule, b: FirewallRule) {
  const addr = (v: string) => canonicalV6(v.trim()) ?? v.trim();
  return {
    name: a.name.trim() !== b.name.trim(),
    ip: addr(a.ip) !== addr(b.ip),
    service: a.port !== b.port || a.protocol !== b.protocol,
  };
}

// The form's pickers are steps of the same sheet, never a second sheet on top of it.
type Step = "form" | "type" | "client";
const STEP_TITLE = { type: "Select Service Type", client: "Internal IP" } as const;

function RuleForm({
  initial,
  step,
  setStep,
  submitLabel = "Continue",
  onSubmit,
  ...list
}: Clients & {
  initial?: FirewallRule;
  step: Step;
  setStep: (step: Step) => void;
  submitLabel?: string;
  onSubmit: (rule: FirewallRule) => void;
}) {
  // Back from a picker: focus returns to the button that opened it.
  const openers = useRef<Partial<Record<Step, HTMLDivElement | null>>>({});
  const last = useRef<Step>("form");
  useEffect(() => {
    if (step === "form") openers.current[last.current]?.querySelector("button")?.focus();
    last.current = step;
  }, [step]);
  const portTyped = useRef(false);
  // A protocol the user chose (or the edited rule has) is never replaced by a typed port's.
  const protocolChosen = useRef(!!initial);
  const f = useForm<FirewallRule>({
    resolver: zodResolver(firewallRuleSchema),
    defaultValues: initial ?? EMPTY,
  });
  const [ip, port, protocol, name] = useWatch({
    control: f.control,
    name: ["ip", "port", "protocol", "name"],
  });
  const unchanged =
    !!initial && !Object.values(changes(initial, { ip, port, protocol, name })).some(Boolean);
  const type =
    SERVICE_PRESETS.find((s) => s.port === port && s.protocol === protocol)?.name ?? CUSTOM_SERVICE;
  const set = <K extends "name" | "port" | "protocol">(key: K, value: FirewallRule[K]) =>
    f.setValue(key, value as never, {
      shouldDirty: true,
      shouldValidate: f.formState.isSubmitted,
    });
  const pickType = (name: string) => {
    setStep("form");
    const preset = SERVICE_PRESETS.find((s) => s.name === name);
    if (!preset) return;
    const current = f.getValues("name").trim();
    if (current === "" || SERVICE_PRESETS.some((s) => s.name === current)) set("name", preset.name);
    set("port", preset.port);
    set("protocol", preset.protocol);
  };
  // On leaving the field, not per keystroke: "5353" passes through "53".
  const matchTypedPort = () => {
    if (!portTyped.current) return;
    portTyped.current = false;
    const preset = SERVICE_PRESETS.find((s) => s.port === f.getValues("port"));
    if (!preset) return;
    if (!protocolChosen.current) set("protocol", preset.protocol);
    if (f.getValues("name").trim() === "") set("name", preset.name);
  };
  return (
    <>
      <form
        // Hidden, not unmounted: what was typed stays.
        hidden={step !== "form"}
        onSubmit={f.handleSubmit(onSubmit, toastFirstFieldError)}
        noValidate
      >
        <FieldGroup className="gap-3">
          <div
            ref={(el) => void (openers.current.type = el)}
            className="overflow-hidden rounded-2xl border border-line"
          >
            <ChoiceRow label="Service Type" value={type} onClick={() => setStep("type")} />
          </div>
          <Field>
            <FieldLabel htmlFor="fw-name">Service Name</FieldLabel>
            <Input id="fw-name" className="h-11" autoComplete="off" {...f.register("name")} />
          </Field>
          <Field>
            <FieldLabel htmlFor="fw-ip">Internal IP</FieldLabel>
            <Input
              id="fw-ip"
              className="h-11"
              autoComplete="off"
              autoCapitalize="off"
              spellCheck={false}
              placeholder="2001:db8::10"
              {...f.register("ip")}
            />
            <div ref={(el) => void (openers.current.client = el)}>
              <Button
                type="button"
                variant="secondary"
                size="pill"
                className="w-full"
                onClick={() => setStep("client")}
              >
                Select from Clients
              </Button>
            </div>
            <FieldDescription className="text-[13px]">
              If the device&apos;s IPv6 address changes, the rule stops working for it.
            </FieldDescription>
          </Field>
          <div className="flex gap-3">
            <Field className="min-w-0 flex-1">
              <FieldLabel htmlFor="fw-port">Port</FieldLabel>
              <Input
                id="fw-port"
                className="h-11"
                inputMode="numeric"
                autoComplete="off"
                {...f.register("port", {
                  setValueAs: (v: string) => (v === "" ? Number.NaN : Number(v)),
                  onChange: () => {
                    portTyped.current = true;
                  },
                  onBlur: matchTypedPort,
                })}
              />
            </Field>
            <Field className="w-auto">
              <FieldLabel id="fw-proto">Protocol</FieldLabel>
              <Controller
                control={f.control}
                name="protocol"
                render={({ field }) => (
                  <ToggleGroup
                    aria-labelledby="fw-proto"
                    value={[field.value]}
                    onValueChange={(v) => {
                      if (!v[0]) return;
                      protocolChosen.current = true;
                      field.onChange(v[0]);
                    }}
                    spacing={1}
                    className="rounded-full bg-surface-2 p-1"
                  >
                    {FIREWALL_PROTOCOLS.map((p) => (
                      <ToggleGroupItem
                        key={p}
                        value={p}
                        className="h-9 min-w-14 rounded-full px-3 text-ink-muted hover:bg-transparent data-pressed:bg-surface data-pressed:text-ink"
                      >
                        {protocolLabel(p)}
                      </ToggleGroupItem>
                    ))}
                  </ToggleGroup>
                )}
              />
            </Field>
          </div>
          <p className="text-[13px] text-ink-muted">
            The rule opens this port on that device to the internet over IPv6.
          </p>
        </FieldGroup>
        <FormFooter>
          <Button type="submit" size="pill" className="w-full sm:w-auto" disabled={unchanged}>
            {submitLabel}
          </Button>
        </FormFooter>
      </form>
      {step === "type" && (
        <div className="max-h-[60dvh] overflow-y-auto">
          <RadioList
            label="Select Service Type"
            value={type}
            onSelect={pickType}
            options={[
              { value: CUSTOM_SERVICE, label: CUSTOM_SERVICE, hint: "Your own port and protocol" },
              ...SERVICE_PRESETS.map((s) => ({
                value: s.name,
                label: s.name,
                hint: `Port ${s.port} · ${protocolLabel(s.protocol)}`,
              })),
            ]}
          />
        </div>
      )}
      {step === "client" && (
        <ClientPickerList
          {...list}
          value={canonicalV6(ip.trim()) ?? ""}
          onSelect={(v) => {
            f.setValue("ip", v, { shouldDirty: true, shouldValidate: f.formState.isSubmitted });
            setStep("form");
          }}
        />
      )}
    </>
  );
}

// What the edit changes, old against new; only the changed parts.
function EditSummary({ from, to }: { from: FirewallRule; to: FirewallRule }) {
  const changed = changes(from, to);
  const service = (r: FirewallRule) => `${protocolLabel(r.protocol, "sentence")} port ${r.port}`;
  return (
    <div className="flex flex-col gap-2 break-words">
      {(changed.service || changed.ip) && (
        <p>
          {service(from)} on {from.ip} becomes {service(to)}
          {changed.ip && ` on ${to.ip}`}.
        </p>
      )}
      {changed.name && (
        <p>
          The name &ldquo;{from.name || "Unnamed rule"}&rdquo; becomes &ldquo;{to.name}&rdquo;.
        </p>
      )}
    </div>
  );
}

// Add, or edit when `editing` is given: the rule form (sheet on phones, dialog from lg
// up), then the typed word.
export function RuleFlow(
  p: Clients & {
    open: boolean;
    editing?: Rule;
    onOpenChange: (open: boolean) => void;
    pending: boolean;
    onConfirm: (rule: FirewallRule, confirm: string) => void;
  },
) {
  const [rule, setRule] = useState<FirewallRule | null>(null);
  const [step, setStep] = useState<Step>("form");
  const initial = p.editing && formRule(p.editing);
  const back = () => setStep("form");
  const close = () => {
    setRule(null);
    setStep("form");
    p.onOpenChange(false);
  };
  return (
    <>
      <FormDialog
        open={p.open && !rule}
        onOpenChange={(o) => !o && (step === "form" ? close() : back())}
        onBack={step === "form" ? undefined : back}
        title={
          step !== "form"
            ? STEP_TITLE[step]
            : initial
              ? "Edit Firewall Rule"
              : "Add a firewall rule"
        }
      >
        <RuleForm
          step={step}
          setStep={setStep}
          initial={initial}
          onSubmit={setRule}
          clients={p.clients}
          clientsFailed={p.clientsFailed}
        />
      </FormDialog>
      <TypedConfirmDialog
        open={rule !== null}
        onOpenChange={(o) => !o && close()}
        title={initial ? "Change this rule?" : "Open this port to the internet?"}
        description={
          rule &&
          (initial ? (
            <EditSummary from={initial} to={rule} />
          ) : (
            <p>
              {rule.name}: {protocolLabel(rule.protocol, "sentence")} port {rule.port} on {rule.ip}{" "}
              will accept connections from the internet over IPv6.
            </p>
          ))
        }
        expected={IPV6_FIREWALL_CONFIRM}
        confirmLabel={initial ? "Change rule" : "Add rule"}
        pending={p.pending}
        onConfirm={(typed) => {
          if (rule) p.onConfirm(rule, typed);
          close();
        }}
      />
    </>
  );
}

export function RemoveRuleConfirm(p: {
  target: FirewallView["rules"][number] | null;
  onClose: () => void;
  pending: boolean;
  onConfirm: (id: string, confirm: string) => void;
}) {
  const readdable = FIREWALL_PROTOCOLS.some((x) => x === p.target?.protocol);
  return (
    <TypedConfirmDialog
      open={p.target !== null}
      onOpenChange={(o) => !o && p.onClose()}
      title="Remove this rule?"
      description={
        p.target && (
          <p>
            {p.target.name || "This rule"} will stop accepting connections.
            {!readdable &&
              ` The panel can't add ${protocolLabel(p.target.protocol)} rules, so putting this one back needs the Deco app.`}
          </p>
        )
      }
      expected={IPV6_FIREWALL_CONFIRM}
      confirmLabel="Remove rule"
      pending={p.pending}
      onConfirm={(typed) => {
        if (p.target) p.onConfirm(p.target.id, typed);
        p.onClose();
      }}
    />
  );
}
