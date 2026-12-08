import type { JobView } from "@shared/schemas/jobs";
import type { Status } from "@shared/schemas/status";

export function makeStatus(
  over: { deco?: Partial<Status["deco"]> } & Partial<Omit<Status, "deco">> = {},
): Status {
  const { deco, ...rest } = over;
  return {
    deco: {
      state: "connected",
      readOnly: false,
      readOnlyReason: null,
      firmware: "1.8.2",
      retryAt: null,
      lockReason: null,
      pinnedFingerprint: null,
      seenFingerprint: null,
      ...deco,
    },
    decoMode: "fake",
    writes: [],
    writesStopped: null,
    activeJobId: null,
    staleJobs: { count: 0, ids: [] },
    ...rest,
  };
}

export function makeJob(over: Partial<JobView> = {}): JobView {
  return {
    id: 7,
    area: "led",
    name: "LED",
    state: "sending",
    disruptive: false,
    paths: [],
    busyUntil: null,
    error: null,
    createdAt: 1,
    updatedAt: 1,
    ...over,
  };
}
