// Test helper: a diag_samples row with nothing measured.
import type { DiagSample } from "./diagSamplesRepo.ts";

export const sample = (ts: number, over: Partial<DiagSample> = {}): DiagSample => ({
  ts,
  inetStatus: null,
  dialStatus: null,
  linkStatus: null,
  decoMs: null,
  decoLoss: null,
  gatewayMs: null,
  gatewayLoss: null,
  dnsMs: null,
  dnsLoss: null,
  v4Ms: null,
  v4Loss: null,
  v6Ms: null,
  v6Loss: null,
  ...over,
});
