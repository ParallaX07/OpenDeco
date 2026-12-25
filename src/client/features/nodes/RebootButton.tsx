import { REBOOT_CONFIRM, type NodeDetail } from "@shared/schemas/nodes";
import { useState } from "react";
import { TypedConfirmDialog } from "@/components/TypedConfirmDialog";
import { Button } from "@/components/ui/button";
import { useStatus } from "@/hooks/useStatus";
import { useReboot } from "./useNodes";

// Reboot a satellite Deco behind the typed word. Disabled while the write is not verified or its
// area is off, and always for the main Deco or the whole network (MAIN_REBOOT_REASON on the
// server); the short reason sits under it.
export function RebootButton(p: {
  label: string;
  targets: NodeDetail[];
  writable: { ok: boolean; reason: string | null };
  // Reboot Network: it includes the main Deco, which the panel does not reboot.
  wholeNetwork?: boolean;
}) {
  const { data: status } = useStatus();
  const [open, setOpen] = useState(false);
  const reboot = useReboot();
  const areaOn = status?.writes.includes("reboot") ?? false;
  const main = p.wholeNetwork || p.targets.some((n) => n.role === "main");
  const why = main
    ? p.wholeNetwork
      ? "Includes the main Deco. Use the Deco app."
      : "Main Deco: reboot it in the Deco app."
    : !p.writable.ok
      ? p.writable.reason
      : !areaOn
        ? "Changes to Reboot are off."
        : p.targets.length === 0
          ? "No connected Deco to reboot."
          : null;
  return (
    <div className="flex flex-col gap-2 pt-4">
      <Button
        type="button"
        variant="destructive"
        size="pill"
        className="w-full"
        disabled={why !== null || reboot.isPending}
        onClick={() => setOpen(true)}
      >
        {p.label}
      </Button>
      {why && <p className="text-center text-[13px] text-ink-muted">{why}</p>}
      <TypedConfirmDialog
        open={open}
        onOpenChange={setOpen}
        title={p.label}
        description={
          <p>
            Devices connected through this Deco lose their connection for a few minutes. A reboot
            cannot be undone. The computer running the panel must be wired to the main Deco. Keep
            the Deco app ready on a phone. If the satellite does not come back, switch its power off
            and on.
          </p>
        }
        expected={REBOOT_CONFIRM}
        confirmLabel="Reboot"
        pending={reboot.isPending}
        onConfirm={(confirm) => {
          setOpen(false);
          reboot.mutate({ ids: p.targets.map((n) => n.id), confirm });
        }}
      />
    </div>
  );
}
