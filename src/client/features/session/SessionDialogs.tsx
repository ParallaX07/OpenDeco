import { ACCEPT_HOST_KEY_CONFIRM, CLEAR_WRITES_CONFIRM } from "@shared/schemas/status";
import { TypedConfirmDialog } from "@/components/TypedConfirmDialog";
import { useSessionActions } from "@/hooks/useSessionActions";
import { useStatus } from "@/hooks/useStatus";
import { lazyDialog } from "@/lib/lazy";
import { useUiStore } from "@/stores/ui";
import type { UnlockLoginDialogProps } from "./UnlockLoginDialog";

const UnlockLoginDialog = lazyDialog<UnlockLoginDialogProps>(() =>
  import("./UnlockLoginDialog").then((m) => m.UnlockLoginDialog),
);

// The three dialogs the banner opens. Mounted once in the app frame.
export function SessionDialogs() {
  const dialog = useUiStore((s) => s.dialog);
  const closeDialog = useUiStore((s) => s.closeDialog);
  const { data: status } = useStatus();
  const actions = useSessionActions();
  const onOpenChange = (open: boolean) => {
    if (!open) closeDialog();
  };
  const seen = status?.deco.seenFingerprint ?? "";
  const stoppedJob = status?.writesStopped?.jobId;

  return (
    <>
      <UnlockLoginDialog
        open={dialog === "unlock-login"}
        onOpenChange={onOpenChange}
        pending={actions.unlock.isPending}
        lockReason={status?.deco.lockReason}
        onSubmit={(v) => actions.unlock.mutate(v)}
      />
      <TypedConfirmDialog
        open={dialog === "host-key" && seen !== ""}
        onOpenChange={onOpenChange}
        title="Accept the new Deco host key"
        description={
          <>
            <p>
              The Deco presented a different SSH key than the one the panel pinned. A firmware
              update does this, and a reboot may too. Accept only if you expected it.
            </p>
            <p className="mt-2 break-all text-[13px] text-ink-muted">
              Pinned: {status?.deco.pinnedFingerprint ?? "none"}
            </p>
            <p className="mt-1 break-all text-[13px]">Seen: {seen}</p>
          </>
        }
        expected={ACCEPT_HOST_KEY_CONFIRM}
        confirmLabel="Accept key"
        pending={actions.acceptHostKey.isPending}
        onConfirm={() => actions.acceptHostKey.mutate(seen)}
      />
      <TypedConfirmDialog
        open={dialog === "clear-writes" && stoppedJob !== undefined}
        onOpenChange={onOpenChange}
        title="Clear the writes-stopped state"
        description={
          <p>
            {status?.writesStopped?.reason}. Check the Deco (and the app) first. Clearing lets
            writes run again.
          </p>
        }
        expected={CLEAR_WRITES_CONFIRM}
        confirmLabel="Clear"
        pending={actions.clearWrites.isPending}
        onConfirm={() => stoppedJob !== undefined && actions.clearWrites.mutate(stoppedJob)}
      />
    </>
  );
}
