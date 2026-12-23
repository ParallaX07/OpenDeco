// The phone's client detail: a bottom sheet over the list.
import type { ClientView } from "@shared/schemas/clients";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import { ClientDetail } from "./ClientDetail";

export type ClientSheetProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  client: ClientView | undefined;
};

export function ClientSheet(p: ClientSheetProps) {
  return (
    <Sheet open={p.open} onOpenChange={p.onOpenChange}>
      <SheetContent>
        <SheetTitle className="sr-only">Client detail</SheetTitle>
        {p.client ? <ClientDetail key={p.client.mac} client={p.client} /> : null}
      </SheetContent>
    </Sheet>
  );
}
