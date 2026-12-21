// A short Wi-Fi verdict for one client from its signal level, band and the
// Deco it is on (and that Deco's own backhaul). Pure. The levels are the Deco
// app's: 3 Strong, 2 Medium, else Weak, and a level of 0 is "no reading"
// (docs/protocol/diagnostics.md 1.6). dBm is shown as evidence only.

import type { ClientView } from "../../../shared/schemas/clients.ts";
import type { ClientDiagnosis } from "../../../shared/schemas/diagnostics.ts";
import { limits } from "../../limits.ts";
import { isWeakLevel } from "./evidence.ts";

export type ClientNodeFacts = {
  name: string;
  // Null for the main Deco and when the node list does not say.
  backhaul: { type: "wired" | "wireless"; level: number | null } | null;
};

type Body = Omit<ClientDiagnosis, "mac" | "readAt" | "stale">;

export function diagnoseClient(
  client: Pick<ClientView, "online" | "band" | "signalLevel" | "signalDbm" | "nodeName">,
  node: ClientNodeFacts | null,
): Body {
  const nodeBackhaul = node?.backhaul
    ? {
        type: node.backhaul.type,
        level: node.backhaul.level,
        weak: node.backhaul.type === "wireless" && isWeakLevel(node.backhaul.level),
      }
    : null;
  const base = {
    signalLevel: client.signalLevel,
    signalDbm: client.signalDbm,
    band: client.band,
    nodeName: client.nodeName,
    nodeBackhaul,
  };

  if (!client.online) {
    return {
      ...base,
      level: "offline",
      title: "Offline",
      explanation: "This device is not connected right now.",
      advice: [],
    };
  }
  if (client.band === "wired") {
    return {
      ...base,
      level: "wired",
      title: "Wired",
      explanation: "This device uses a cable, so Wi-Fi signal does not apply.",
      advice: [],
    };
  }

  const level = client.signalLevel;
  const dbm = client.signalDbm !== null ? ` (${client.signalDbm} dBm)` : "";
  const where = client.nodeName ? ` to ${client.nodeName}` : "";
  const nodeNote = nodeBackhaul?.weak
    ? ` ${node!.name} itself has a weak link to the main Deco, which slows every device on it.`
    : "";
  const nodeAdvice = nodeBackhaul?.weak
    ? [`Move ${node!.name} closer to another Deco, or connect it with an Ethernet cable.`]
    : [];

  if (level === null || level <= 0) {
    return {
      ...base,
      level: "unknown",
      title: "No signal reading",
      explanation: `The Deco gave no signal level for this device.${nodeNote}`,
      advice: nodeAdvice,
    };
  }
  if (level >= limits.diagSignalStrongLevel) {
    return {
      ...base,
      level: "strong",
      title: nodeBackhaul?.weak ? `Strong signal, weak link behind it` : "Strong signal",
      explanation: `The Wi-Fi signal${where} is strong${dbm}.${nodeNote}`,
      advice: nodeAdvice,
    };
  }
  if (level >= limits.diagSignalMediumLevel) {
    return {
      ...base,
      level: "medium",
      title: nodeBackhaul?.weak ? "Medium signal, weak link behind it" : "Medium signal",
      explanation: `The Wi-Fi signal${where} is medium${dbm}. Speed can drop with distance.${nodeNote}`,
      advice: nodeAdvice,
    };
  }
  return {
    ...base,
    level: "weak",
    title: "Weak signal",
    explanation: `The Wi-Fi signal${where} is weak${dbm}, so this device is slow or drops out.${nodeNote}`,
    advice: [
      "Move the device closer to a Deco, or move a Deco closer to the device.",
      ...(client.band === "5"
        ? ["The 5 GHz band reaches less far than 2.4 GHz; walls and floors weaken it most."]
        : []),
      ...nodeAdvice,
    ],
  };
}
