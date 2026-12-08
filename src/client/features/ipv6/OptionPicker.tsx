import { Check } from "lucide-react";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import { useIsDesktop } from "@/hooks/useIsDesktop";
import { cn } from "cn";

export type Option<T extends string> = {
  value: T;
  label: string;
  // Shown under the label; with `disabled` it says why.
  hint?: string;
  disabled?: boolean;
};

function List<T extends string>(p: {
  options: Option<T>[];
  value: T;
  onSelect: (v: T) => void;
  label: string;
}) {
  return (
    <div role="radiogroup" aria-label={p.label} className="divide-y divide-line">
      {p.options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          aria-checked={o.value === p.value}
          disabled={o.disabled}
          onClick={() => p.onSelect(o.value)}
          className={cn(
            "flex min-h-14 w-full items-center justify-between gap-3 px-1 py-2 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring",
            o.disabled && "opacity-50",
          )}
        >
          <span className="min-w-0">
            <span className="block text-base font-medium">{o.label}</span>
            {o.hint && <span className="block text-[13px] text-ink-muted">{o.hint}</span>}
          </span>
          <Check
            className={cn("size-5 shrink-0 text-brand-ink", o.value !== p.value && "invisible")}
            aria-hidden
          />
        </button>
      ))}
    </div>
  );
}

// Radio-list sub-screen: a bottom sheet on phones, a dialog from lg up.
export function OptionPicker<T extends string>(p: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  options: Option<T>[];
  value: T;
  onSelect: (v: T) => void;
}) {
  const desktop = useIsDesktop();
  const list = (
    <List
      options={p.options}
      value={p.value}
      label={p.title}
      onSelect={(v) => {
        p.onSelect(v);
        p.onOpenChange(false);
      }}
    />
  );
  return desktop ? (
    <Dialog open={p.open} onOpenChange={p.onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{p.title}</DialogTitle>
        </DialogHeader>
        {list}
      </DialogContent>
    </Dialog>
  ) : (
    <Sheet open={p.open} onOpenChange={p.onOpenChange}>
      <SheetContent>
        <SheetTitle>{p.title}</SheetTitle>
        {list}
      </SheetContent>
    </Sheet>
  );
}
