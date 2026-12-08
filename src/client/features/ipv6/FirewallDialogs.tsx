import { zodResolver } from "@hookform/resolvers/zod";
import {
  FIREWALL_PROTOCOLS,
  IPV6_FIREWALL_CONFIRM,
  firewallRuleSchema,
  type FirewallRule,
} from "@shared/schemas/ipv6";
import { useState } from "react";
import { Controller, useForm } from "react-hook-form";
import { TypedConfirmDialog } from "@/components/TypedConfirmDialog";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import { useIsDesktop } from "@/hooks/useIsDesktop";
import { toastFirstFieldError } from "@/lib/forms";

const EMPTY = { ip: "", port: undefined as unknown as number, protocol: "tcp", name: "" } as const;

function RuleForm({ onSubmit }: { onSubmit: (rule: FirewallRule) => void }) {
  const f = useForm<FirewallRule>({
    resolver: zodResolver(firewallRuleSchema),
    defaultValues: EMPTY,
  });
  return (
    <form onSubmit={f.handleSubmit(onSubmit, toastFirstFieldError)} noValidate>
      <FieldGroup className="gap-3">
        <Field>
          <FieldLabel htmlFor="fw-name">Name</FieldLabel>
          <Input id="fw-name" className="h-11" autoComplete="off" {...f.register("name")} />
        </Field>
        <Field>
          <FieldLabel htmlFor="fw-ip">IPv6 address of the device</FieldLabel>
          <Input
            id="fw-ip"
            className="h-11"
            autoComplete="off"
            autoCapitalize="off"
            spellCheck={false}
            placeholder="2001:db8::10"
            {...f.register("ip")}
          />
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
                  onValueChange={(v) => v[0] && field.onChange(v[0])}
                  spacing={1}
                  className="rounded-full bg-surface-2 p-1"
                >
                  {FIREWALL_PROTOCOLS.map((p) => (
                    <ToggleGroupItem
                      key={p}
                      value={p}
                      className="h-9 min-w-14 rounded-full px-3 text-ink-muted hover:bg-transparent data-pressed:bg-surface data-pressed:text-ink"
                    >
                      {p.toUpperCase()}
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
      <DialogFooter>
        <Button type="submit" size="pill" className="w-full sm:w-auto">
          Continue
        </Button>
      </DialogFooter>
    </form>
  );
}

// Add: the rule form (sheet on phones, dialog from lg up), then the typed word.
export function AddRuleFlow(p: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  pending: boolean;
  onConfirm: (rule: FirewallRule, confirm: string) => void;
}) {
  const desktop = useIsDesktop();
  const [rule, setRule] = useState<FirewallRule | null>(null);
  const close = () => {
    setRule(null);
    p.onOpenChange(false);
  };
  return (
    <>
      {desktop ? (
        <Dialog open={p.open && !rule} onOpenChange={(o) => !o && close()}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Add a firewall rule</DialogTitle>
            </DialogHeader>
            <RuleForm onSubmit={setRule} />
          </DialogContent>
        </Dialog>
      ) : (
        <Sheet open={p.open && !rule} onOpenChange={(o) => !o && close()}>
          <SheetContent>
            <SheetTitle>Add a firewall rule</SheetTitle>
            <RuleForm onSubmit={setRule} />
          </SheetContent>
        </Sheet>
      )}
      <TypedConfirmDialog
        open={rule !== null}
        onOpenChange={(o) => !o && close()}
        title="Open this port to the internet?"
        description={
          rule && (
            <p>
              {rule.name}: {rule.protocol.toUpperCase()} {rule.port} on {rule.ip} will accept
              connections from the internet over IPv6.
            </p>
          )
        }
        expected={IPV6_FIREWALL_CONFIRM}
        confirmLabel="Add rule"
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
  target: { id: string; name: string } | null;
  onClose: () => void;
  pending: boolean;
  onConfirm: (id: string, confirm: string) => void;
}) {
  return (
    <TypedConfirmDialog
      open={p.target !== null}
      onOpenChange={(o) => !o && p.onClose()}
      title="Remove this rule?"
      description={<p>{p.target?.name || "This rule"} will stop accepting connections.</p>}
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
