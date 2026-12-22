import { NOT_VERIFIED_HINT } from "@shared/schemas/hints";

// Why a control is read-only: its write has not been run against this Deco.
export function NotVerified({ show }: { show: boolean }) {
  if (!show) return null;
  return <p className="px-1 text-[13px] text-ink-muted">{NOT_VERIFIED_HINT}.</p>;
}
