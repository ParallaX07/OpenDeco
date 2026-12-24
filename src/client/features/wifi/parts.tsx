import { Eye, EyeOff } from "lucide-react";
import { lazy, Suspense } from "react";
import { TypedConfirmDialog } from "@/components/TypedConfirmDialog";
import { Button } from "@/components/ui/button";
import { Item, ItemActions, ItemTitle } from "@/components/ui/item";
import { Skeleton } from "@/components/ui/skeleton";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { wifiQrString } from "@/lib/wifi";
import { cn } from "cn";
import { FormDialog } from "../clients/dialogs";
import { Card } from "../ipv6/rows";
import { useWifiPasswords } from "./useWifi";

// A bottom sheet on phones, a dialog from lg up.
export const EditPanel = FormDialog;

// Loading rows, as tall as the rows that replace them.
export function RowsSkeleton({ rows }: { rows: number }) {
  return (
    <Card>
      {Array.from({ length: rows }, (_, i) => (
        <Item key={i} size="row">
          <Skeleton className="h-4 w-2/5" />
        </Item>
      ))}
    </Card>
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
      className="flex w-full flex-wrap"
    >
      {p.options.map((o) => (
        <ToggleGroupItem key={o.value} value={String(o.value)} className="flex-1">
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
      <ItemTitle className="line-clamp-none">Password</ItemTitle>
      <ItemActions className="min-w-0 gap-1">
        <span
          className="min-w-0 truncate text-[13px] text-ink-muted tabular-nums"
          title={p.shown ? (p.value ?? undefined) : undefined}
        >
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
            <span className="relative size-5">
              {[Eye, EyeOff].map((Icon, i) => (
                <Icon
                  key={i}
                  aria-hidden
                  className={cn(
                    "absolute inset-0 size-5 transition-opacity duration-(--dur-in) ease-out",
                    p.shown !== (i === 1) && "opacity-0",
                  )}
                />
              ))}
            </span>
          </Button>
        )}
      </ItemActions>
    </Item>
  );
}

const QR_SIZE = 176;
const qrSkeleton = <Skeleton className="rounded-xl" style={{ width: QR_SIZE, height: QR_SIZE }} />;
const loadQr = () => import("qrcode.react").then((m) => ({ default: m.QRCodeSVG }));
const QRCodeSVG = lazy(loadQr);

function QrPreview(p: { ssid: string; password?: string; hidden: boolean }) {
  // The password only comes from the server when the user did not just type one.
  const pw = useWifiPasswords(p.password === undefined);
  const password = p.password ?? pw.data?.main ?? null;
  const ready = password !== null;
  return (
    <div className="flex flex-col items-center gap-2">
      {ready ? (
        <Suspense fallback={qrSkeleton}>
          <QRCodeSVG
            value={wifiQrString({ ssid: p.ssid, password, hidden: p.hidden })}
            size={QR_SIZE}
            marginSize={2}
            level="M"
            title="Wi-Fi QR code"
            className="rounded-xl [&>path:first-child]:fill-qr-bg [&>path:last-child]:fill-qr-fg"
          />
        </Suspense>
      ) : (
        qrSkeleton
      )}
      <p className="text-center text-[13px] text-ink-muted">
        {ready || !pw.isError
          ? "Scan to rejoin after the change."
          : "Could not read the current password."}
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
