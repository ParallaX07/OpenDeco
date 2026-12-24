import {
  Field,
  FieldContent,
  FieldDescription,
  FieldLabel,
  FieldTitle,
} from "@/components/ui/field";
import { FormDialog } from "@/features/clients/dialogs";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";

export type Option<T extends string> = {
  value: T;
  label: string;
  icon?: React.ReactNode;
  // Shown under the label; with `disabled` it says why.
  hint?: React.ReactNode;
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
      className="gap-0"
    >
      {p.options.map((o) => (
        <FieldLabel
          key={o.value}
          className="border-line has-[>[data-slot=field]]:rounded-none has-[>[data-slot=field]]:border-0 has-[>[data-slot=field]]:not-last:border-b"
        >
          <Field
            orientation="horizontal"
            data-disabled={o.disabled}
            className="min-h-14 items-center gap-3 px-1 py-2 has-[>[data-slot=field-content]]:items-center"
          >
            {o.icon}
            <FieldContent>
              <FieldTitle className="text-base">{o.label}</FieldTitle>
              {o.hint && <FieldDescription className="text-[13px]">{o.hint}</FieldDescription>}
            </FieldContent>
            <RadioGroupItem
              value={o.value}
              disabled={o.disabled}
              className="size-5 border-ink-muted"
            />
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
  return (
    <FormDialog open={p.open} onOpenChange={p.onOpenChange} title={p.title}>
      <RadioList
        options={p.options}
        value={p.value}
        label={p.title}
        onSelect={(v) => {
          p.onSelect(v);
          p.onOpenChange(false);
        }}
      />
    </FormDialog>
  );
}
