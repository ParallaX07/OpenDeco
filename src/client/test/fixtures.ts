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
    rollback: null,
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

import type { ClientView } from "@shared/schemas/clients";
import type { OverviewView } from "@shared/schemas/overview";

export function makeClient(over: Partial<ClientView> = {}): ClientView {
  return {
    mac: "MAC-00000012",
    name: "Pixel",
    type: "phone",
    online: true,
    ip: "192.168.68.100",
    nodeId: "n2",
    nodeName: "Deco-Node-2",
    band: "5",
    downKBps: 10,
    upKBps: 2,
    signalLevel: 3,
    signalDbm: -39,
    isMe: false,
    vendor: null,
    ...over,
  };
}

export function makeOverview(over: Partial<OverviewView> = {}): OverviewView {
  return {
    readAt: 1_000,
    stale: false,
    internet: { status: "online", cablePlugged: true, connectType: "pppoe" },
    wan: { ip: "203.0.113.4", type: "pppoe" },
    nodes: [
      {
        id: "n1",
        name: "Deco-Node-1",
        role: "main",
        model: "M4R",
        firmware: null,
        mac: null,
        ip: null,
        online: true,
        backhaul: null,
        clientCount: 2,
        downKBps: 1,
        upKBps: 1,
      },
      {
        id: "n2",
        name: "Deco-Node-2",
        role: "satellite",
        model: "M4R",
        firmware: null,
        mac: null,
        ip: null,
        online: true,
        backhaul: { type: "wired", band: null, signalLevel: null },
        clientCount: 3,
        downKBps: 1,
        upKBps: 1,
      },
    ],
    clients: { online: 5, total: 9 },
    speed: { downKBps: 39, upKBps: 11 },
    ...over,
  };
}
