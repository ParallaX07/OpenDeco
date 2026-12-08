import { useSessionActions } from "@/hooks/useSessionActions";
import { useStatus } from "@/hooks/useStatus";
import { useJobsStore, isTerminal } from "@/stores/jobs";
import { useSessionUiStore } from "@/stores/session";
import { useUiStore } from "@/stores/ui";
import { SessionBannerView } from "./SessionBannerView";

export function SessionBanner() {
  const { data, isError } = useStatus();
  const actions = useSessionActions();
  const { expanded, toggleExpanded, dismissed, dismiss } = useSessionUiStore();
  const openDialog = useUiStore((s) => s.openDialog);
  const current = useJobsStore((s) => s.current);
  const jobInFlight =
    (data?.activeJobId ?? null) !== null || (current !== null && !isTerminal(current.state));

  return (
    <SessionBannerView
      status={data}
      failed={isError}
      jobInFlight={jobInFlight}
      expanded={expanded}
      dismissed={dismissed}
      actionPending={actions.release.isPending || actions.resume.isPending}
      onToggleExpanded={toggleExpanded}
      onAction={(action, key) => {
        if (action === "release") actions.release.mutate();
        else if (action === "resume") actions.resume.mutate();
        else if (action === "dismiss") dismiss(key);
        else openDialog(action);
      }}
    />
  );
}
