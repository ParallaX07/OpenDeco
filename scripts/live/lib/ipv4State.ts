// Plain-English IPv4 state for a stop reason or problem line: the reason is shown
// in the panel's header, so it never carries raw JSON, an address or a MAC.

const word = (v: unknown): string =>
  typeof v === "string" && /^[a-z_ ]{1,20}$/i.test(v) ? v.replace(/_/g, " ") : "unknown";

// e.g. "IPv4 was offline after the step (link connected, internet offline)".
export function ipv4Down(
  when: string,
  v: { dial_status?: unknown; inet_status?: unknown },
): string {
  return `IPv4 was offline ${when} (link ${word(v.dial_status)}, internet ${word(v.inet_status)})`;
}
