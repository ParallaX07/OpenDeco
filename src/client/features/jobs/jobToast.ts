import { DONE_LINGER_MS } from "@shared/polling";
import type { JobView } from "@shared/schemas/jobs";
import { toast } from "sonner";

// What each write is called on screen; registry names are internal.
const WRITE_LABEL: Record<string, string> = {
  AUTO_LED_SET: "LED",
  IPV6_SET: "IPv6 settings",
  IPV6_FIREWALL_LIST_ADD: "Add firewall rule",
  IPV6_FIREWALL_LIST_REMOVE: "Remove firewall rule",
  WIRELESS_SET: "Wi-Fi settings",
  FAST_ROAMING_SET: "Fast Roaming",
  BEAMFORMING_SET: "Beamforming",
  WIFI_SCHEDULE_SETTINGS_SET: "Wi-Fi Schedule",
  CLIENT_LIST_SET: "Client settings",
  CLIENT_LIST_BLOCK: "Block device",
  BLOCKED_LIST_UNBLOCK: "Unblock device",
  IP_RESERVATION_LIST_ADD: "Add reservation",
  IP_RESERVATION_MODIFY: "Edit reservation",
  IP_RESERVATION_LIST_REMOVE: "Remove reservation",
};

export function jobText(job: JobView, secondsLeft: number | null): string {
  const what = WRITE_LABEL[job.name] ?? job.name;
  switch (job.state) {
    case "queued":
      return `${what}: waiting for its turn`;
    case "snapshotting":
      return `${what}: saving the current settings`;
    case "sending":
      return `${what}: sending`;
    case "router_busy":
      return secondsLeft === null
        ? `${what}: router busy`
        : `${what}: router busy, retrying in ${secondsLeft} s`;
    case "verifying":
      return `${what}: verifying`;
    case "done":
      return `${what}: done`;
    case "restored":
      return `${what}: restored the previous value`;
    case "failed":
      return `${what}: failed${job.error ? `, ${job.error}` : ""}`;
  }
}

export const jobToastId = (job: JobView) => `write-job-${job.id}`;

// One sonner toast per write job, updated in place as the job moves on
// (same id), so the live state never stacks or shifts the page. In flight it
// stays up; done fades after the linger; failed and restored stay until closed.
export function showJobToast(job: JobView, secondsLeft: number | null, onClose: () => void): void {
  const id = jobToastId(job);
  const text = jobText(job, secondsLeft);
  switch (job.state) {
    case "done":
      toast.success(text, { id, duration: DONE_LINGER_MS, closeButton: false });
      return;
    case "restored":
      toast.warning(text, { id, duration: Infinity, closeButton: true, onDismiss: onClose });
      return;
    case "failed":
      toast.error(text, { id, duration: Infinity, closeButton: true, onDismiss: onClose });
      return;
    default:
      toast.loading(text, { id, duration: Infinity, dismissible: false });
  }
}
