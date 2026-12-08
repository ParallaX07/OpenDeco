import { ChevronRight } from "lucide-react";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemTitle,
} from "@/components/ui/item";
import { Switch } from "@/components/ui/switch";
import { cn } from "cn";

// Grouped-list card and rows (DESIGN.md "Grouped list card").
export function Card({ children, className }: { children: React.ReactNode; className?: string }) {
  return (
    <ItemGroup
      className={cn("gap-0 divide-y divide-line overflow-hidden rounded-2xl bg-surface", className)}
    >
      {children}
    </ItemGroup>
  );
}

export function SectionLabel({ children }: { children: React.ReactNode }) {
  return <h2 className="px-1 pt-2 text-[13px] font-semibold text-ink-muted">{children}</h2>;
}

export function InfoRow({ label, value }: { label: string; value: string | null }) {
  return (
    <Item size="row" className="justify-between gap-4">
      <ItemTitle className="line-clamp-none text-base">{label}</ItemTitle>
      <span className="min-w-0 text-right text-sm break-all text-ink-muted tabular-nums">
        {value ?? "Not set"}
      </span>
    </Item>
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
    <Item
      size="row"
      render={<button type="button" onClick={p.onClick} disabled={p.disabled} />}
      className="justify-between gap-4 text-left hover:bg-surface-2 disabled:opacity-60 disabled:hover:bg-transparent"
    >
      <ItemTitle className="line-clamp-none text-base">{p.label}</ItemTitle>
      <ItemActions className="min-w-0 gap-1 text-sm text-ink-muted">
        <span className="truncate">{p.value}</span>
        <ChevronRight className="size-5 shrink-0" aria-hidden />
      </ItemActions>
    </Item>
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
    <Item size="row" className="justify-between gap-4">
      <ItemContent className="min-w-0 gap-0">
        <ItemTitle className="line-clamp-none text-base">{p.label}</ItemTitle>
        {p.helper && (
          <ItemDescription className="text-[13px] text-ink-muted">{p.helper}</ItemDescription>
        )}
      </ItemContent>
      <ItemActions>
        <Switch
          size="lg"
          checked={p.checked}
          onCheckedChange={p.onChange}
          disabled={p.disabled}
          aria-label={p.label}
          // Tokens only: a visible off track in both themes; a disabled-on switch
          // goes grey, not teal, so it reads as disabled.
          className="data-unchecked:bg-ink-muted/40 data-disabled:data-checked:bg-ink-muted"
        />
      </ItemActions>
    </Item>
  );
}
