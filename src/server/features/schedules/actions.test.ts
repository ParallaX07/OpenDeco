// The allow-list: a change to it, or to a grade under it, must fail here.

import { afterEach, describe, expect, it } from "vite-plus/test";
import {
  SCHEDULE_ACTIONS,
  SCHEDULE_AREAS,
  type ScheduleAction,
} from "../../../shared/schemas/schedules.ts";
import { makeTempDb } from "../../db/testDb.ts";
import { getEntry } from "../../deco/registry.ts";
import { checkPolicy } from "../../gate/policy.ts";
import { macHash } from "../../repos/deviceMetaRepo.ts";
import type { ScheduleRow } from "../../repos/schedulesRepo.ts";
import { overrideLimits } from "../../testing/limits.ts";
import { createReads } from "../reads.ts";
import { SCHEDULE_RUNNERS } from "./actions.ts";
import { WRITE_APPLIERS } from "../../deco/fake/index.ts";
import { testDeco } from "../../testing/scheduleDeco.ts";

let cleanup: (() => void) | undefined;
afterEach(() => cleanup?.());

const PHONE = "MAC-00000014";

describe("schedulable actions", () => {
  it("is exactly this closed list", () => {
    expect(SCHEDULE_ACTIONS).toEqual(["guest_on", "guest_off", "block", "unblock"]);
    expect(Object.keys(SCHEDULE_RUNNERS)).toEqual([...SCHEDULE_ACTIONS]);
  });

  it("sends only writes the app's own gate takes: m4-verified, no typed word, no rollback", async () => {
    const t = makeTempDb();
    const restore = overrideLimits({
      postWriteLockoutMs: 50,
      lockNeverClosedCutoffMs: 5,
      lockedPortProbeGapMs: 2,
      minRequestGapMs: 0,
    });
    cleanup = () => {
      restore();
      t.cleanup();
    };
    const deco = testDeco(t.db, ["wifi", "clients"], WRITE_APPLIERS);
    const reads = createReads({ port: deco.port, session: { status: deco.status } });
    const deps = {
      db: t.db,
      reads,
      gate: deco.gate,
      host: () => ({ macs: new Set<string>(), ips: new Set(["192.168.68.2"]) }),
    };
    const run = async (action: ScheduleAction) => {
      const row = { action, targetHash: macHash(PHONE), creatorHash: null } as ScheduleRow;
      const plan = await SCHEDULE_RUNNERS[action](deps, row);
      expect(plan.kind).toBe("send");
      if (plan.kind !== "send") return;
      const started = await plan.send();
      expect(started.ok).toBe(true);
      if (started.ok) expect((await started.finished)[0]!.state).toBe("done");
      await deco.gate.settled();
    };
    // Guest starts off in the fixture; block before unblock.
    for (const a of ["guest_on", "guest_off", "block", "unblock"] as const) await run(a);

    expect(deco.sent.map((s) => s.name)).toEqual([
      "WIRELESS_SET",
      "WIRELESS_SET",
      "CLIENT_LIST_BLOCK",
      "BLOCKED_LIST_UNBLOCK",
    ]);
    expect(deco.sent[0]!.body.params).toEqual({
      band2_4: { guest: { enable: true } },
      band5_1: { guest: { enable: true } },
    });
    // Each body passes the policy with nothing unverified allowed and no word typed.
    for (const [i, s] of deco.sent.entries()) {
      const entry = getEntry(s.name)!;
      expect(entry.grade).toBe("m4-verified");
      expect(entry.rollback ?? false).toBe(false);
      const area = SCHEDULE_AREAS[SCHEDULE_ACTIONS[i]!];
      expect(() =>
        checkPolicy({
          area,
          write: s.name,
          read: s.name === "WIRELESS_SET" ? "WIRELESS_GET" : "BLOCKED_LIST_GET",
          enabledAreas: [area],
          allowUnverified: false,
          params: s.body.params,
          stopped: undefined,
        }),
      ).not.toThrow();
    }
  });
});

describe("a scheduled guest-off", () => {
  it.each([
    ["the main network's switch moved", "band2_4.host.enable"],
    ["the read-back did not match", "band5_1.guest.enable"],
  ])("sends nothing back and stops writes when %s", async (_, moved) => {
    const t = makeTempDb();
    const restore = overrideLimits({
      postWriteLockoutMs: 50,
      lockNeverClosedCutoffMs: 5,
      lockedPortProbeGapMs: 2,
      minRequestGapMs: 0,
      wifiReadbackSettleMs: 1,
    });
    cleanup = () => {
      restore();
      t.cleanup();
    };
    const [band, net] = moved.split(".") as [string, string];
    const merge = WRITE_APPLIERS[0x4008]!;
    const deco = testDeco(t.db, ["wifi"], {
      ...WRITE_APPLIERS,
      // Something besides the write moves once it is applied.
      0x4008: {
        ...merge,
        apply: (cur: any, params: any) => {
          const next = merge.apply(cur, params) as Record<string, any>;
          next[band][net].enable = !next[band][net].enable;
          return next;
        },
      },
    });
    const reads = createReads({ port: deco.port, session: { status: deco.status } });
    const deps = { db: t.db, reads, gate: deco.gate };
    const wireless = deco.get("WIRELESS_GET");
    // An open Guest Network, on.
    for (const b of ["band2_4", "band5_1"]) {
      Object.assign(wireless[b].guest, { enable: true, encryption_mode: "none", password: "" });
    }
    const plan = await SCHEDULE_RUNNERS.guest_off(deps, {} as ScheduleRow);
    if (plan.kind !== "send") throw new Error(plan.kind);
    const started = await plan.send();
    if (!started.ok) throw new Error(started.error);
    expect((await started.finished)[0]!.state).toBe("failed");
    await deco.gate.settled();
    expect(deco.sent).toHaveLength(1);
    expect(deco.gate.writesStopped()).toBeTruthy();
  });
});
