import { DONE_LINGER_MS } from "@shared/polling";
import { PRIORITY_RESTORED_SHORT } from "@shared/schemas/clients";
import { QOS_KEPT_OFF } from "@shared/schemas/qos";
import type { JobView } from "@shared/schemas/jobs";
import { REBOOT_UNPROVEN } from "@shared/schemas/nodes";
import { toast } from "sonner";

// What each write is called on screen; registry names are internal.
export const WRITE_LABEL: Record<string, string> = {
  AUTO_LED_SET: "LED",
  IPV6_SET: "IPv6 settings",
  IPV6_FIREWALL_LIST_ADD: "Add firewall rule",
  IPV6_FIREWALL_LIST_MODIFY: "Edit firewall rule",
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
  NICKNAME_SET: "Location",
  DEVICE_LIST_REBOOT: "Reboot",
  REBOOT_SCHEDULE_SET: "Reboot Schedule",
  NETWORK_OPTIMIZATION_OPTIMIZE: "Network Optimization",
  BANDWIDTH_SET: "QoS",
  ECO_MODE_SETTINGS_SET: "ECO Mode",
  CLIENT_ISOLATION_SET: "Device Isolation",
  CLIENT_LIST_REMOVE: "Remove offline device",
  IPV4_SET: "IPv4",
  DHCP_SET: "DHCP Server",
  LAN_IP_SET: "LAN IP",
  UPNP_SET: "UPnP",
  SIP_ALG_SET: "SIP ALG",
  DDNS_SET: "DDNS",
  PORT_FORWARDING_ADD: "Add port forwarding rule",
  PORT_FORWARDING_MODIFY: "Edit port forwarding rule",
  PORT_FORWARDING_DELETE: "Remove port forwarding rule",
  ROUTE_STATIC_ADD: "Add static route",
  ROUTE_STATIC_MODIFY: "Edit static route",
  ROUTE_STATIC_REMOVE: "Remove static route",
  MAC_CLONE_SET: "MAC Clone",
  FIXED_WAN_PORT_SET: "WAN Port",
  VLAN_SET: "IPTV/VLAN",
  WPS_SET: "WPS",
  MONTHLY_REPORT_MGR_SET: "Monthly Report",
};

export function jobText(job: JobView, secondsLeft: number | null): string {
  const what = WRITE_LABEL[job.name] ?? job.name;
  // A reboot's waits are not a countdown to a retry, and it has nothing to verify.
  if (job.name === "DEVICE_LIST_REBOOT") {
    if (job.state === "router_busy") return `${what}: waiting for the Deco to come back`;
    if (job.state === "done") return `${what}: ${job.error ?? "the Deco is back online"}`;
  }
  // Optimize waits for the Wi-Fi to come back, not for a retry. A done job may carry a note.
  if (job.name === "NETWORK_OPTIMIZATION_OPTIMIZE") {
    if (job.state === "router_busy") {
      return `${what}: the network may be unstable during optimization`;
    }
    if (job.state === "done") return `${what}: ${job.error ?? "done"}`;
  }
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
      return job.error?.startsWith(PRIORITY_RESTORED_SHORT)
        ? `${what}: ${PRIORITY_RESTORED_SHORT}`
        : `${what}: restored the previous value`;
    case "failed":
      return `${what}: failed${job.error ? `, ${job.error}` : ""}`;
  }
}

export const jobToastId = (job: JobView) => `write-job-${job.id}`;

// One sonner toast per write job, updated in place as the job moves on
// (same id), so the live state never stacks or shifts the page. In flight it
// stays up; done fades after the linger; failed and restored stay until closed.
export type RollbackActions = { keep: () => void; revert: () => void };

const STEP_LABEL: Record<string, string> = {
  deco_internet: "Deco internet",
  wan_address: "WAN address",
  gateway_ping: "Gateway ping",
  dns: "DNS",
};
const STATUS_LABEL = {
  pass: "ok",
  warn: "warning",
  fail: "failed",
  skipped: "skipped",
  unknown: "unknown",
} as const;

// "Deco internet ok, WAN address ok, ..." or "checking the connection".
export function checkSummary(check: NonNullable<JobView["rollback"]>["check"]): string {
  if (!check) return "Checking the connection";
  return check.steps.map((s) => `${STEP_LABEL[s.step]} ${STATUS_LABEL[s.status]}`).join(", ");
}

function showRollbackToast(
  job: JobView,
  secondsLeft: number | null,
  onClose: () => void,
  actions?: RollbackActions,
): void {
  const id = jobToastId(job);
  const what = WRITE_LABEL[job.name] ?? job.name;
  const rb = job.rollback!;
  const cause: Record<string, string> = {
    user: "you chose Revert",
    timeout: "nobody answered",
    check_failed: "the connection check failed",
    boot: "the panel restarted",
    partial: "a request failed part-way",
    verify_failed: "the read-back did not match",
    unverified: "the change could not be confirmed",
  };
  const keepWait =
    rb.keepNotBefore === null ? 0 : Math.ceil((rb.keepNotBefore - Date.now()) / 1000);
  switch (rb.state) {
    case "pending":
      toast.warning(
        rb.deadline === null
          ? `${what}: applied. Waiting for the Deco to come back before the revert countdown starts`
          : rb.noAutoRevert
            ? `${what}: applied. Keep these changes? With no answer in ${secondsLeft ?? 0} s it stays as it is and writes stop`
            : `${what}: applied. Keep these changes? Reverting in ${secondsLeft ?? 0} s`,
        {
          id,
          className: "tabular-nums",
          duration: Infinity,
          // Must stay dismissible: sonner ignores a cancel (Revert) click on a toast that
          // is not. A swiped-away toast comes back with the next countdown tick or poll.
          dismissible: true,
          description:
            keepWait > 0
              ? `The Deco may still be applying this. Keep opens in ${keepWait} s. ${checkSummary(rb.check)}`
              : checkSummary(rb.check),
          action:
            actions && rb.deadline !== null && keepWait <= 0
              ? { label: "Keep Changes", onClick: actions.keep }
              : undefined,
          cancel: actions && { label: "Revert", onClick: actions.revert },
        },
      );
      return;
    case "kept":
      toast.success(`${what}: changes kept`, { id, duration: DONE_LINGER_MS, closeButton: false });
      return;
    case "reverted":
      toast.warning(
        `${what}: reverting to the previous settings (${cause[rb.reason ?? ""] ?? "reverted"})`,
        { id, duration: DONE_LINGER_MS, closeButton: false },
      );
      return;
    case "revert_failed": {
      const why = job.error?.includes(QOS_KEPT_OFF)
        ? `${QOS_KEPT_OFF}; writes are stopped until you clear the stop`
        : `could not revert${job.error ? `, ${job.error}` : ""}`;
      toast.error(`${what}: ${why}`, {
        id,
        duration: Infinity,
        closeButton: true,
        onDismiss: onClose,
      });
      return;
    }
    case "expired":
      toast.info(`${what}: changes kept (the revert window passed while the panel was down)`, {
        id,
        duration: DONE_LINGER_MS,
        closeButton: false,
      });
  }
}

export function showJobToast(
  job: JobView,
  secondsLeft: number | null,
  onClose: () => void,
  actions?: RollbackActions,
): void {
  const id = jobToastId(job);
  const text = jobText(job, secondsLeft);
  if (job.state === "done" && job.rollback) {
    showRollbackToast(job, secondsLeft, onClose, actions);
    return;
  }
  switch (job.state) {
    case "done":
      if (
        job.error?.startsWith(REBOOT_UNPROVEN) ||
        (job.name === "NETWORK_OPTIMIZATION_OPTIMIZE" && job.error)
      ) {
        toast.warning(text, { id, duration: Infinity, closeButton: true, onDismiss: onClose });
        return;
      }
      toast.success(text, { id, duration: DONE_LINGER_MS, closeButton: false });
      return;
    case "restored":
      toast.warning(text, { id, duration: Infinity, closeButton: true, onDismiss: onClose });
      return;
    case "failed":
      toast.error(text, { id, duration: Infinity, closeButton: true, onDismiss: onClose });
      return;
    default:
      toast.loading(text, {
        id,
        className: "tabular-nums",
        duration: Infinity,
        dismissible: false,
      });
  }
}
