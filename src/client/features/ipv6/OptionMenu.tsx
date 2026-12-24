import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
} from "@/components/ui/dropdown-menu";
import type { OptionPickerProps } from "./OptionPicker";
import { openedRow } from "./rows";

// The option list from md up: drops down from the row that opened it.
export function OptionMenu(p: OptionPickerProps<string>) {
  return (
    <DropdownMenu open={p.open} onOpenChange={p.onOpenChange}>
      <DropdownMenuContent
        anchor={openedRow}
        finalFocus={() => openedRow() ?? true}
        aria-label={p.title}
        className="max-w-90"
      >
        <DropdownMenuRadioGroup value={p.value} onValueChange={(v: string) => p.onSelect(v)}>
          {p.options.map((o) => (
            <DropdownMenuRadioItem key={o.value} value={o.value} disabled={o.disabled} closeOnClick>
              {o.icon}
              <span className="flex min-w-0 flex-col">
                <span className="font-[550]">{o.label}</span>
                {o.hint && <span className="text-[13px] text-ink-muted">{o.hint}</span>}
              </span>
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
