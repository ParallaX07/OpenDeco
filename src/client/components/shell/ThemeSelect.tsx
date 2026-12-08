import { Monitor, Moon, Sun } from "lucide-react";
import { cn } from "cn";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { useUiStore, type Theme } from "@/stores/ui";

const options: { value: Theme; label: string; icon: typeof Sun }[] = [
  { value: "system", label: "System", icon: Monitor },
  { value: "light", label: "Light", icon: Sun },
  { value: "dark", label: "Dark", icon: Moon },
];

// Segmented control: surface-2 track, surface active pill.
// `iconsOnly`: labels stay for screen readers (the narrow sidebar).
export function ThemeSelect({
  className,
  iconsOnly = false,
}: {
  className?: string;
  iconsOnly?: boolean;
}) {
  const theme = useUiStore((s) => s.theme);
  const setTheme = useUiStore((s) => s.setTheme);
  return (
    <ToggleGroup
      aria-label="Theme"
      value={[theme]}
      // A single choice: clicking the active item must not clear it.
      onValueChange={(v) => v[0] && setTheme(v[0] as Theme)}
      spacing={0}
      className={cn("flex w-full rounded-full bg-surface-2 p-1", className)}
    >
      {options.map(({ value, label, icon: Icon }) => (
        <ToggleGroupItem
          key={value}
          value={value}
          aria-label={label}
          className="min-h-11 flex-1 gap-1.5 rounded-full px-2 text-ink-muted hover:bg-transparent data-pressed:bg-surface data-pressed:text-ink"
        >
          <Icon className="size-4" aria-hidden />
          <span className={iconsOnly ? "sr-only" : undefined}>{label}</span>
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  );
}
