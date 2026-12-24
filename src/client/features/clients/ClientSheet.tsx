// The client detail over the list: a bottom sheet on phones, the right panel up to lg.
import type { ClientView } from "@shared/schemas/clients";
import { Freshness } from "@/components/Freshness";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import { useIsWide } from "@/hooks/useIsDesktop";
import { ClientDetail } from "./ClientDetail";

export type ClientSheetProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  client: ClientView | undefined;
  // The list's read behind `client`.
  readAt?: number;
  stale?: boolean;
  refreshing?: boolean;
};

export function ClientSheet(p: ClientSheetProps) {
  const wide = useIsWide();
  const body = (
    <>
      <Freshness readAt={p.readAt} stale={p.stale} refreshing={p.refreshing} />
      {p.client ? <ClientDetail key={p.client.mac} client={p.client} /> : null}
    </>
  );
  return wide ? (
    <Dialog open={p.open} onOpenChange={p.onOpenChange}>
      <DialogContent>
        <DialogTitle className="sr-only">Client detail</DialogTitle>
        {body}
      </DialogContent>
    </Dialog>
  ) : (
    <Sheet open={p.open} onOpenChange={p.onOpenChange}>
      <SheetContent>
        <SheetTitle className="sr-only">Client detail</SheetTitle>
        {body}
      </SheetContent>
    </Sheet>
  );
}
