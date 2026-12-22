import {
  Field,
  FieldContent,
  FieldDescription,
  FieldLabel,
  FieldTitle,
} from "@/components/ui/field";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import { useIsDesktop } from "@/hooks/useIsDesktop";

export type Option<T extends string> = {
  value: T;
  label: string;
  // Shown under the label; with `disabled` it says why.
  hint?: string;
  disabled?: boolean;
};

export function RadioList<T extends string>(p: {
  options: Option<T>[];
  value: T;
  onSelect: (v: T) => void;
  label: string;
}) {
  return (
    <RadioGroup
      aria-label={p.label}
      value={p.value}
      onValueChange={(v) => p.onSelect(v as T)}
      className="gap-0 divide-y divide-line"
    >
      {p.options.map((o) => (
        <FieldLabel
          key={o.value}
          className="has-[>[data-slot=field]]:rounded-none has-[>[data-slot=field]]:border-0"
        >
          <Field
            orientation="horizontal"
            data-disabled={o.disabled}
            className="min-h-14 items-center px-1 py-2"
          >
            <FieldContent>
              <FieldTitle className="text-base">{o.label}</FieldTitle>
              {o.hint && <FieldDescription className="text-[13px]">{o.hint}</FieldDescription>}
            </FieldContent>
            <RadioGroupItem value={o.value} disabled={o.disabled} />
          </Field>
        </FieldLabel>
      ))}
    </RadioGroup>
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
    <RadioList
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
