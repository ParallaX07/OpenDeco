import { FIREWALL_PROTOCOLS, IPV6_FIREWALL_CONFIRM, type FirewallView } from "@shared/schemas/ipv6";
import { TypedConfirmDialog } from "@/components/TypedConfirmDialog";
import { protocolLabel } from "./firewallPresets";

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
