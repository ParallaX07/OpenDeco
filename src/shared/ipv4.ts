// IPv4 helpers for the reservation checks (server) and its form (client).

// "192.168.68.10" -> 32-bit unsigned int, or null.
export function ipv4ToInt(ip: string): number | null {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(ip.trim());
  if (!m) return null;
  const parts = m.slice(1).map(Number);
  if (parts.some((p) => p > 255)) return null;
  return ((parts[0]! << 24) | (parts[1]! << 16) | (parts[2]! << 8) | parts[3]!) >>> 0;
}

export function intToIpv4(n: number): string {
  return [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join(".");
}

// A netmask as its prefix length (0-32), or null when its ones are not contiguous.
export function maskPrefix(mask: number): number | null {
  const inverted = ~mask >>> 0;
  if ((inverted & (inverted + 1)) >>> 0 !== 0) return null;
  return 32 - (inverted === 0 ? 0 : 32 - Math.clz32(inverted));
}

// The first and last address of ip/mask.
export function subnetRange(ip: number, mask: number): { first: number; last: number } {
  const first = (ip & mask) >>> 0;
  return { first, last: (first | ~mask) >>> 0 };
}
