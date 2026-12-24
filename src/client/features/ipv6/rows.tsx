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

// A flat full-bleed group: row text lines up with the page title. <Item size="row">
// draws its own inset divider and hover; this adds the divider under any other
// child (li, div). Put it on the group element of a list that isn't a <Card>.
export const groupClass =
  "-mx-4 flex w-auto flex-col gap-0 *:not-data-[slot=item]:relative *:not-data-[slot=item]:after:pointer-events-none *:not-data-[slot=item]:after:absolute *:not-data-[slot=item]:after:inset-x-4 *:not-data-[slot=item]:after:bottom-0 *:not-data-[slot=item]:after:h-px *:not-data-[slot=item]:after:bg-line *:last:after:hidden";

export function Card({ children, className }: { children: React.ReactNode; className?: string }) {
  return <ItemGroup className={cn(groupClass, className)}>{children}</ItemGroup>;
}

const TITLE = "line-clamp-none";

// 28px above in a gap-3 column.
export function SectionLabel({ children }: { children: React.ReactNode }) {
  return <h2 className="pt-4 text-sm font-medium text-ink-muted">{children}</h2>;
}

export function InfoRow({ label, value }: { label: string; value: string | null }) {
  return (
    <Item size="row" className="justify-between gap-4">
      <ItemTitle className={TITLE}>{label}</ItemTitle>
      <span className="min-w-0 text-right text-[13px] wrap-anywhere text-ink-muted tabular-nums">
        {value ?? "Not set"}
      </span>
    </Item>
  );
}

// The row whose choices are open, so a dropdown can hang from it and give focus back.
let opened: HTMLElement | null = null;
export const openedRow = () => (opened?.isConnected ? opened : null);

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
      render={<button type="button" disabled={p.disabled} />}
      onClick={(e: React.MouseEvent<HTMLElement>) => {
        opened = e.currentTarget;
        p.onClick();
      }}
      className="justify-between gap-4 text-left focus-visible:ring-inset disabled:opacity-60"
    >
      <ItemTitle className={TITLE}>{p.label}</ItemTitle>
      <ItemActions className="min-w-0 gap-1 text-[13px] text-ink-muted">
        <span className="truncate" title={p.value}>
          {p.value}
        </span>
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
        <ItemTitle className={TITLE}>{p.label}</ItemTitle>
        {p.helper && (
          <ItemDescription className="line-clamp-none text-[13px] text-ink-muted">
            {p.helper}
          </ItemDescription>
        )}
      </ItemContent>
      <ItemActions>
        <Switch
          size="lg"
          checked={p.checked}
          onCheckedChange={p.onChange}
          disabled={p.disabled}
          aria-label={p.label}
        />
      </ItemActions>
    </Item>
  );
}
