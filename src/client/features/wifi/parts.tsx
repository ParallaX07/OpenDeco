import { Eye, EyeOff } from "lucide-react";
import { QRCodeSVG } from "qrcode.react";
import { TypedConfirmDialog } from "@/components/TypedConfirmDialog";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Item, ItemActions, ItemTitle } from "@/components/ui/item";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import { Skeleton } from "@/components/ui/skeleton";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { useIsDesktop } from "@/hooks/useIsDesktop";
import { wifiQrString } from "@/lib/wifi";
import { useWifiPasswords } from "./useWifi";

// A bottom sheet on phones, a dialog from lg up.
export function EditPanel(p: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  children: React.ReactNode;
}) {
  const desktop = useIsDesktop();
  return desktop ? (
    <Dialog open={p.open} onOpenChange={p.onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{p.title}</DialogTitle>
        </DialogHeader>
        {p.children}
      </DialogContent>
    </Dialog>
  ) : (
    <Sheet open={p.open} onOpenChange={p.onOpenChange}>
      <SheetContent>
        <SheetTitle>{p.title}</SheetTitle>
        {p.children}
      </SheetContent>
    </Sheet>
  );
}

// Segmented single-choice control (shadcn ToggleGroup) for short option lists.
export function Segmented<T extends string | number>(p: {
  label: string;
  value: T;
  options: { value: T; label: string }[];
  onChange: (v: T) => void;
  disabled?: boolean;
}) {
  return (
    <ToggleGroup
      aria-label={p.label}
      value={[String(p.value)]}
      onValueChange={(v) => {
        const hit = p.options.find((o) => String(o.value) === v[0]);
        if (hit) p.onChange(hit.value);
      }}
      disabled={p.disabled}
      spacing={1}
      className="flex-wrap rounded-2xl bg-surface-2 p-1"
    >
      {p.options.map((o) => (
        <ToggleGroupItem
          key={o.value}
          value={String(o.value)}
          className="h-9 min-w-16 flex-1 rounded-full px-3 text-ink-muted hover:bg-transparent data-pressed:bg-surface data-pressed:text-ink"
        >
          {o.label}
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  );
}

// Password row: hidden until "Show" fetches it from the reveal endpoint.
export function PasswordRow(p: {
  hasPassword: boolean;
  shown: boolean;
  onToggle: () => void;
  value: string | null | undefined;
  loading: boolean;
}) {
  return (
    <Item size="row" className="justify-between gap-3">
      <ItemTitle className="line-clamp-none text-base">Password</ItemTitle>
      <ItemActions className="min-w-0 gap-1">
        <span className="min-w-0 truncate text-sm text-ink-muted tabular-nums">
          {!p.hasPassword
            ? "None"
            : p.shown
              ? p.loading
                ? "Loading…"
                : (p.value ?? "Not set")
              : "••••••••"}
        </span>
        {p.hasPassword && (
          <Button
            type="button"
            variant="ghost"
            size="icon-touch"
            aria-label={p.shown ? "Hide password" : "Show password"}
            onClick={p.onToggle}
          >
            {p.shown ? <EyeOff className="size-5" /> : <Eye className="size-5" />}
          </Button>
        )}
      </ItemActions>
    </Item>
  );
}

const QR_SIZE = 176;

function QrPreview(p: { ssid: string; password?: string; hidden: boolean }) {
  // The password only comes from the server when the user did not just type one.
  const pw = useWifiPasswords(p.password === undefined);
  const password = p.password ?? pw.data?.main ?? null;
  const ready = password !== null;
  return (
    <div className="flex flex-col items-center gap-2">
      {ready ? (
        <QRCodeSVG
          value={wifiQrString({ ssid: p.ssid, password, hidden: p.hidden })}
          size={QR_SIZE}
          marginSize={2}
          level="M"
          title="Wi-Fi QR code"
          className="rounded-xl [&>path:first-child]:fill-qr-bg [&>path:last-child]:fill-qr-fg"
        />
      ) : (
        <Skeleton className="rounded-xl" style={{ width: QR_SIZE, height: QR_SIZE }} />
      )}
      <p className="text-center text-[13px] text-ink-muted">
        {ready || !pw.isError
          ? "Scan to rejoin once the change is done."
          : "Could not read the current password for the code."}
      </p>
    </div>
  );
}

// Guarded main-network write: the new credentials as a QR code, the warning,
// then the typed word.
export function MainConfirm(p: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  ssid: string;
  password?: string;
  hidden: boolean;
  summary: string;
  confirmWord: string;
  pending: boolean;
  onConfirm: (typed: string) => void;
}) {
  return (
    <TypedConfirmDialog
      open={p.open}
      onOpenChange={p.onOpenChange}
      title="Change the Wi-Fi network?"
      description={
        <div className="flex flex-col gap-3">
          <p>{p.summary}</p>
          <p>
            Every Wi-Fi device drops and has to reconnect. Do this from a device on Ethernet, and
            keep the Deco app ready on a phone.
          </p>
          {p.open && <QrPreview ssid={p.ssid} password={p.password} hidden={p.hidden} />}
        </div>
      }
      expected={p.confirmWord}
      confirmLabel="Apply"
      pending={p.pending}
      onConfirm={p.onConfirm}
    />
  );
}
