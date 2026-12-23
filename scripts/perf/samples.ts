// A full retention window of minute samples, so measurements see a long-running panel:
// the server mirrors the whole table in memory once Connection History is read.
import type { Db } from "../../src/server/db/client.ts";
import { limits } from "../../src/server/limits.ts";
import { diagSamplesRepo } from "../../src/server/repos/diagSamplesRepo.ts";

export function fillSamples(db: Db, now = Date.now()): number {
  const rows = limits.diagHistoryRetentionMs / limits.diagHistoryIntervalMs;
  db.$client.transaction(() => {
    for (let i = 0; i < rows; i++) {
      diagSamplesRepo.insert(db, {
        ts: now - i * limits.diagHistoryIntervalMs,
        inetStatus: "online",
        dialStatus: "connected",
        linkStatus: "plugged",
        decoMs: 3.2,
        decoLoss: 0,
        gatewayMs: 5.4,
        gatewayLoss: 0,
        dnsMs: 12.1,
        dnsLoss: 0,
        v4Ms: 21.7,
        v4Loss: 0,
        v6Ms: 24.3,
        v6Loss: 0,
      });
    }
  })();
  return rows;
}
