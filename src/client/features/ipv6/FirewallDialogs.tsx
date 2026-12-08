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
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import { useIsDesktop } from "@/hooks/useIsDesktop";
import { toastFirstFieldError } from "@/lib/forms";
import { cn } from "cn";

const EMPTY = { ip: "", port: undefined as unknown as number, protocol: "tcp", name: "" } as const;

function RuleForm({ onSubmit }: { onSubmit: (rule: FirewallRule) => void }) {
  const f = useForm<FirewallRule>({
    resolver: zodResolver(firewallRuleSchema),
    defaultValues: EMPTY,
  });
  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={f.handleSubmit(onSubmit, toastFirstFieldError)}
      noValidate
    >
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="fw-name">Name</Label>
        <Input id="fw-name" className="h-11" autoComplete="off" {...f.register("name")} />
      </div>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="fw-ip">IPv6 address of the device</Label>
        <Input
          id="fw-ip"
          className="h-11"
          autoComplete="off"
          autoCapitalize="off"
          spellCheck={false}
          placeholder="2001:db8::10"
          {...f.register("ip")}
        />
      </div>
      <div className="flex gap-3">
        <div className="flex min-w-0 flex-1 flex-col gap-1.5">
          <Label htmlFor="fw-port">Port</Label>
          <Input
            id="fw-port"
            className="h-11"
            inputMode="numeric"
            autoComplete="off"
            {...f.register("port", {
              setValueAs: (v: string) => (v === "" ? Number.NaN : Number(v)),
            })}
          />
        </div>
        <div className="flex flex-col gap-1.5">
          <Label id="fw-proto">Protocol</Label>
          <Controller
            control={f.control}
            name="protocol"
            render={({ field }) => (
              <div
                role="radiogroup"
                aria-labelledby="fw-proto"
                className="flex gap-1 rounded-full bg-surface-2 p-1"
              >
                {FIREWALL_PROTOCOLS.map((p) => (
                  <button
                    key={p}
                    type="button"
                    role="radio"
                    aria-checked={field.value === p}
                    onClick={() => field.onChange(p)}
                    className={cn(
                      "h-9 min-w-14 rounded-full px-3 text-sm font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring",
                      field.value === p ? "bg-surface text-ink" : "text-ink-muted",
                    )}
                  >
                    {p.toUpperCase()}
                  </button>
                ))}
              </div>
            )}
          />
        </div>
      </div>
      <p className="text-[13px] text-ink-muted">
        The rule opens this port on that device to the internet over IPv6.
      </p>
      <DialogFooter>
        <Button
          type="submit"
          className="h-11 w-full rounded-full bg-brand px-5 text-brand-fg sm:w-auto"
        >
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
