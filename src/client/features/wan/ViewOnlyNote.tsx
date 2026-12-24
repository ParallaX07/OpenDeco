import { Info } from "lucide-react";
import { Alert, AlertDescription } from "@/components/ui/alert";

// For settings the panel only shows.
export function ViewOnlyNote({ children }: { children: React.ReactNode }) {
  return (
    <Alert role="note" className="rounded-xl border-0 bg-surface-2">
      <Info aria-hidden />
      <AlertDescription>{children}</AlertDescription>
    </Alert>
  );
}
