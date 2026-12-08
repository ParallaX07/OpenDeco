import { Monitor, Moon, Sun } from "lucide-react";
import { cn } from "cn";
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
    <div
      role="radiogroup"
      aria-label="Theme"
      className={cn("flex rounded-full bg-surface-2 p-1", className)}
    >
      {options.map(({ value, label, icon: Icon }) => (
        <button
          key={value}
          type="button"
          role="radio"
          aria-checked={theme === value}
          onClick={() => setTheme(value)}
          className={cn(
            "flex min-h-11 flex-1 items-center justify-center gap-1.5 rounded-full px-2 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring",
            theme === value ? "bg-surface text-ink" : "text-ink-muted",
          )}
        >
          <Icon className="size-4" aria-hidden />
          <span className={iconsOnly ? "sr-only" : undefined}>{label}</span>
        </button>
      ))}
    </div>
  );
}
