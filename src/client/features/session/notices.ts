import type { Status } from "@shared/schemas/status";
import { formatClock } from "@/lib/format";

export type NoticeSeverity = "ok" | "info" | "warn" | "danger";
export type NoticeAction =
  | "release"
  | "resume"
  | "unlock-login"
  | "host-key"
  | "clear-writes"
  | "dismiss";

export type Notice = {
  key: string;
  severity: NoticeSeverity;
  text: string;
  detail?: string;
  action?: NoticeAction;
};

const until = (ms: number | null) => (ms === null ? "" : ` until ${formatClock(ms)}`);

// Everything the status says, most urgent first. The banner shows the first
// one; the rest sit in the detail overlay. The last entry is always the plain
// connection state.
export function buildNotices(status: Status, dismissed: readonly string[] = []): Notice[] {
  const { deco } = status;
  const out: Notice[] = [];

  if (status.writesStopped) {
    out.push({
      key: "writes-stopped",
      severity: "danger",
      text: `Writes stopped: ${status.writesStopped.reason}`,
      // The reason says why; the job may be a revert that went fine, so the detail stays generic.
      detail: `Writes were stopped after job ${status.writesStopped.jobId}. Check the Deco app, then clear the stop.`,
      action: "clear-writes",
    });
  }
  if (deco.state === "login_locked") {
    out.push({
      key: "login-locked",
      severity: "danger",
      text: "Deco login locked: re-enter the password",
      detail: deco.lockReason ?? undefined,
      action: "unlock-login",
    });
  }
  if (deco.state === "host_key_changed") {
    out.push({
      key: "host-key",
      severity: "danger",
      text: "Deco host key changed",
      detail: deco.seenFingerprint ? `Seen: ${deco.seenFingerprint}` : undefined,
      action: "host-key",
    });
  }
  if (deco.readOnly) {
    out.push({
      key: "read-only",
      severity: "warn",
      text: `Read-only: ${deco.readOnlyReason ?? "firmware changed"}`,
      detail:
        "The panel sends no writes until the probe is rerun and docs/capabilities.md matches the firmware.",
    });
  }
  const staleKey = `stale-jobs:${status.staleJobs.ids.join(",")}`;
  if (status.staleJobs.count > 0 && !dismissed.includes(staleKey)) {
    out.push({
      key: staleKey,
      severity: "warn",
      text: `${status.staleJobs.count} unfinished write job${status.staleJobs.count === 1 ? "" : "s"} from the other mode`,
      detail: `Job ids ${status.staleJobs.ids.join(", ")}. The gate leaves them alone.`,
      action: "dismiss",
    });
  }

  switch (deco.state) {
    case "app_holds_session":
      out.push({
        key: "app-holds",
        severity: "warn",
        text: `The Deco app holds the session; backing off${until(deco.retryAt)}`,
      });
      break;
    case "released_for_app":
      out.push({
        key: "released",
        severity: "info",
        text: `Released for the app${until(deco.retryAt)}`,
        action: "resume",
      });
      break;
    case "not_configured":
      out.push({ key: "state", severity: "warn", text: "Deco not configured" });
      break;
    case "disconnected":
      out.push({ key: "state", severity: "info", text: "Not connected to the Deco" });
      break;
    case "reconnect_wait":
      out.push({
        key: "state",
        severity: "info",
        text: `Reconnecting to the Deco${until(deco.retryAt)}`,
      });
      break;
    case "unreachable":
      out.push({ key: "state", severity: "warn", text: "Deco unreachable" });
      break;
    case "tls_only":
      out.push({
        key: "state",
        severity: "warn",
        text: "This Deco only accepts TLS, which the panel can't use yet",
      });
      break;
    case "connected":
      out.push({
        key: "state",
        severity: "ok",
        // The bar has room for the version only; the full build is in the detail.
        text: deco.firmware ? `Connected · firmware ${deco.firmware.split(" ")[0]}` : "Connected",
        ...(deco.firmware && { detail: `Firmware ${deco.firmware}` }),
        action: "release",
      });
      break;
    default:
      // login_locked and host_key_changed are already listed above.
      break;
  }
  return out;
}
