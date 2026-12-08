import { Switch } from "@base-ui/react/switch";
import { ChevronRight } from "lucide-react";
import { cn } from "cn";

// Grouped-list card and rows (DESIGN.md "Grouped list card").
export function Card({ children, className }: { children: React.ReactNode; className?: string }) {
  return (
    <div className={cn("divide-y divide-line overflow-hidden rounded-2xl bg-surface", className)}>
      {children}
    </div>
  );
}

export function SectionLabel({ children }: { children: React.ReactNode }) {
  return <h2 className="px-1 pt-2 text-[13px] font-semibold text-ink-muted">{children}</h2>;
}

export function InfoRow({ label, value }: { label: string; value: string | null }) {
  return (
    <div className="flex min-h-14 items-center justify-between gap-4 px-4 py-2">
      <span className="text-base font-medium">{label}</span>
      <span className="min-w-0 text-right text-sm break-all text-ink-muted tabular-nums">
        {value ?? "Not set"}
      </span>
    </div>
  );
}

// A row that opens a choice list.
export function ChoiceRow(p: {
  label: string;
  value: string;
  onClick: () => void;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={p.onClick}
      disabled={p.disabled}
      className="flex min-h-14 w-full items-center justify-between gap-4 px-4 py-2 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60"
    >
      <span className="text-base font-medium">{p.label}</span>
      <span className="flex min-w-0 items-center gap-1 text-sm text-ink-muted">
        <span className="truncate">{p.value}</span>
        <ChevronRight className="size-5 shrink-0" aria-hidden />
      </span>
    </button>
  );
}

export function SwitchRow(p: {
  label: string;
  helper?: string;
  checked: boolean;
  onChange: (v: boolean) => void;
  disabled?: boolean;
}) {
  return (
    <div className="flex min-h-14 items-center justify-between gap-4 px-4 py-2">
      <div className="min-w-0">
        <div className="text-base font-medium">{p.label}</div>
        {p.helper && <div className="text-[13px] text-ink-muted">{p.helper}</div>}
      </div>
      <Switch.Root
        checked={p.checked}
        onCheckedChange={p.onChange}
        disabled={p.disabled}
        aria-label={p.label}
        className="relative h-7 w-12 shrink-0 rounded-full bg-line outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring data-checked:bg-brand data-disabled:opacity-60"
      >
        <Switch.Thumb className="block size-5 translate-x-1 rounded-full bg-surface transition-transform data-checked:translate-x-6 motion-reduce:transition-none" />
      </Switch.Root>
    </div>
  );
}
