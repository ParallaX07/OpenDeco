// MAC address helpers shared by the server and the forms.

const HEX_MAC = /^[0-9a-f]{12}$/i;

// A MAC the user typed (colons, dashes, dots or none; any case) as the M4 sends
// new MACs: uppercase hex with dashes. null when it is not 12 hex digits.
export function parseMac(input: string): string | null {
  const hex = input.trim().replace(/[:\-.\s]/g, "");
  if (!HEX_MAC.test(hex)) return null;
  return hex.toUpperCase().replace(/(..)(?=.)/g, "$1-");
}

// A form of any MAC string that compares equal across separator and case, for
// matching a MAC from a URL or the form with the string the router sent. Never
// sent to the router and never logged. Also works on the redacted fixtures.
export const macKey = (mac: string): string => mac.toLowerCase().replace(/[^a-z0-9]/g, "");
