import type { ClientBand, ClientType, ClientView } from "@shared/schemas/clients";
import {
  Cable,
  Camera,
  CircleHelp,
  Cpu,
  Gamepad2,
  Laptop,
  Printer,
  Smartphone,
  Tablet,
  Tv,
  Wifi,
  WifiLow,
  WifiZero,
  type LucideIcon,
} from "lucide-react";
import { formatSpeed } from "@/lib/format";

export const TYPE_ICON: Record<ClientType, LucideIcon> = {
  phone: Smartphone,
  computer: Laptop,
  tablet: Tablet,
  tv: Tv,
  iot: Cpu,
  entertainment: Gamepad2,
  printer: Printer,
  camera: Camera,
  other: CircleHelp,
};

export const TYPE_LABEL: Record<ClientType, string> = {
  phone: "Phone",
  computer: "Computer",
  tablet: "Tablet",
  tv: "TV",
  iot: "Smart device",
  entertainment: "Entertainment",
  printer: "Printer",
  camera: "Camera",
  other: "Device",
};

export const bandLabel = (band: ClientBand): string =>
  band === "wired" ? "Wired" : band === "5" ? "5 GHz" : "2.4 GHz";

// "Deco-Node-2 · 5 GHz"
export function connectedTo(c: ClientView): string | null {
  if (!c.online) return null;
  const parts = [c.nodeName, c.band ? bandLabel(c.band) : null].filter(Boolean);
  return parts.length ? parts.join(" · ") : null;
}

export function signalWord(level: number | null): string {
  if (level === null) return "n/a";
  if (level <= 0) return "None";
  if (level === 1) return "Weak";
  if (level === 2) return "Medium";
  return "Strong";
}

export function TypeIcon({ type, className }: { type: ClientType; className?: string }) {
  const Icon = TYPE_ICON[type];
  return <Icon className={className} aria-hidden />;
}

// Bars by strength; green strong, yellow medium, red weak. Wired shows a cable.
export function SignalIcon({ client }: { client: ClientView }) {
  if (client.band === "wired") {
    return <Cable className="size-5 text-ink-muted" aria-label="Wired" />;
  }
  if (client.signalLevel === null) return <span className="size-5" aria-hidden />;
  const lvl = client.signalLevel;
  const Icon = lvl >= 3 ? Wifi : lvl === 2 ? WifiLow : WifiZero;
  const tone = lvl >= 3 ? "text-ok" : lvl === 2 ? "text-warn" : "text-danger";
  return <Icon className={`size-5 ${tone}`} aria-label={`Signal: ${signalWord(lvl)}`} />;
}

export function Speeds({ client }: { client: ClientView }) {
  if (!client.online || client.downKBps === null) return null;
  return (
    <span className="flex gap-2 text-[13px] tabular-nums">
      <span className="text-down">↓ {formatSpeed(client.downKBps)}</span>
      <span className="text-up">↑ {formatSpeed(client.upKBps ?? 0)}</span>
    </span>
  );
}

export function MeTag() {
  return (
    <span className="rounded-full bg-tag-me-bg px-2 py-0.5 text-[11px] font-medium text-tag-me">
      Me
    </span>
  );
}
