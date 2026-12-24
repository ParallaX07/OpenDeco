import { Info } from "lucide-react";

// Why a screen, or part of it, can only be looked at. One quiet line.
export function ViewOnlyNote({ children, testId }: { children: React.ReactNode; testId?: string }) {
  return (
    <p role="note" data-testid={testId} className="flex gap-2 text-[13px] text-ink-muted">
      <Info className="mt-0.5 size-4 shrink-0" aria-hidden />
      <span>{children}</span>
    </p>
  );
}
