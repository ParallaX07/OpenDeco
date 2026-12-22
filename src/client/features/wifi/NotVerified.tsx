import { NOT_VERIFIED_HINT } from "@shared/schemas/hints";

// Why a control is read-only: its write has not been run against this Deco.
// `what` names the one thing that is read-only when the rest of the card works.
export function NotVerified({ show, what }: { show: boolean; what?: string }) {
  if (!show) return null;
  return (
    <p className="px-1 text-[13px] text-ink-muted">
      {what
        ? `${what}: ${NOT_VERIFIED_HINT.charAt(0).toLowerCase()}${NOT_VERIFIED_HINT.slice(1)}`
        : NOT_VERIFIED_HINT}
      .
    </p>
  );
}
