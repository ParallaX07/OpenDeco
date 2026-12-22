import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { clockToMinutes, minutesToClock } from "@/lib/wifi";

// A router time (minutes after midnight) for a react-hook-form Controller.
export function TimeField(p: {
  id: string;
  label: string;
  value: number;
  onChange: (v: number) => void;
  onBlur: () => void;
}) {
  return (
    <Field>
      <FieldLabel htmlFor={p.id}>{p.label}</FieldLabel>
      <Input
        id={p.id}
        type="time"
        className="h-11"
        defaultValue={minutesToClock(p.value)}
        onBlur={p.onBlur}
        // A half-typed time is NaN, which the schema refuses.
        onChange={(e) => p.onChange(clockToMinutes(e.target.value) ?? Number.NaN)}
      />
    </Field>
  );
}
