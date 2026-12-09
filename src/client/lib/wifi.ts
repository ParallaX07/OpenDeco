// Pure helpers for the Wi-Fi screens.

// Characters the WIFI: QR payload escapes with a backslash.
const QR_SPECIAL = new Set(["\\", ";", ",", ":", '"']);
export const escapeQr = (s: string): string =>
  Array.from(s, (c) => (QR_SPECIAL.has(c) ? `\\${c}` : c)).join("");

// The standard join-a-network payload phones scan:
// WIFI:T:WPA;S:<ssid>;P:<password>;H:<true|false>;;
export function wifiQrString(n: {
  ssid: string;
  password: string;
  open?: boolean;
  hidden: boolean;
}): string {
  const type = n.open ? "nopass" : "WPA";
  const pass = n.open ? "" : `P:${escapeQr(n.password)};`;
  return `WIFI:T:${type};S:${escapeQr(n.ssid)};${pass}H:${n.hidden ? "true" : "false"};;`;
}

// Router schedule times are minutes after midnight in the router's own zone.
export function minutesToClock(min: number): string {
  const h = Math.floor(min / 60);
  const m = min % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

export function clockToMinutes(hhmm: string): number | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec(hhmm);
  if (!m) return null;
  const v = Number(m[1]) * 60 + Number(m[2]);
  return Number(m[1]) < 24 && Number(m[2]) < 60 ? v : null;
}

export const DURATION_LABELS: Record<number, string> = {
  3600: "1 hour",
  14400: "4 hours",
  86400: "1 day",
  [-1]: "Always",
};

export const SECURITY_LABELS: Record<string, string> = {
  none: "None",
  wpa2: "WPA2",
  "wpa2+wpa": "WPA/WPA2",
};
