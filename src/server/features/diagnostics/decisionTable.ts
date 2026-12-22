// The decision table: layer by layer, the first failing layer wins; with no
// failure the first warning does. Pure: it reads the evidence list
// (evidence.ts) and nothing else, so every scenario is a plain test.
// Layers, inputs and the app's wording: docs/protocol/diagnostics.md 1 and 6.

import {
  DIAG_LAYERS,
  type DiagCheck,
  type DiagLayer,
  type Verdict,
} from "../../../shared/schemas/diagnostics.ts";
import { NODE_CAUSES } from "./appWording.ts";

const rank = (l: DiagLayer) => DIAG_LAYERS.indexOf(l);
const str = (c: DiagCheck, k: string): string => String(c.values[k] ?? "");

type Text = { title: string; explanation: string; advice: string[]; refs?: string[] };

function explain(c: DiagCheck, all: readonly DiagCheck[]): Text {
  const by = (id: string) => all.find((x) => x.id === id);
  const reason = str(c, "reason");

  switch (c.layer) {
    case "host_link":
      return c.status === "fail"
        ? {
            title: "This computer is not on a network",
            explanation:
              "The computer running the panel has no LAN address, so nothing else could be tested.",
            advice: [
              "Check this computer's Ethernet cable or Wi-Fi.",
              "In Docker, the container needs network_mode: host.",
            ],
          }
        : {
            title: "This computer is on a different network than the Deco",
            explanation: `${c.evidence}. Checks that reach the Deco may not work from here.`,
            advice: ["Connect this computer to the Deco's network, or set DECO_HOST correctly."],
          };

    case "deco_lan":
      if (c.id === "router_reads") {
        return {
          title: "The Deco's status can't be read right now",
          explanation: `${c.evidence}. Only the checks from this computer are shown; the Deco's own status may be out of date.`,
          advice: [
            "If the Deco app is open on a phone, close it: the Deco allows one admin session at a time.",
            "After a change the Deco's control port stays shut for a few minutes. Run again later.",
          ],
        };
      }
      return reason === "unreachable"
        ? {
            title: "The Deco can't be reached from this computer",
            explanation:
              "The main Deco does not answer a ping and could not be read during this run, so nothing beyond it could be judged.",
            advice: [
              "After a cable is pulled or plugged in, the Deco may be busy working out its ports again. Wait a minute and run again.",
              "Check that the Deco is powered on and its light is not red.",
              "Check this computer's cable or Wi-Fi to the Deco network.",
              "Wait a few minutes after a restart or a change to the LAN settings, then run again.",
            ],
            refs: ["host_link", "router_reads"],
          }
        : {
            title: "The Deco doesn't answer a ping",
            explanation:
              "The Deco's status can be read, so it is up, but it does not answer ICMP from this computer.",
            advice: ["No action needed unless pages on the LAN are slow."],
          };

    case "mesh": {
      const msg = str(c, "inetErrorMsg");
      const cause =
        NODE_CAUSES[reason] ??
        NODE_CAUSES[msg] ??
        (reason === "disconnected" ? NODE_CAUSES.disconnected : undefined);
      const name = str(c, "name");
      if (reason === "weak_backhaul") {
        return {
          title: "Unstable Connection",
          explanation: `${name} reaches the main Deco over a weak Wi-Fi link (signal ${str(c, "backhaulLevel")} of 3), so the clients on it are slow.`,
          advice: [
            `Move ${name} closer to another Deco, or connect it with an Ethernet cable.`,
            "Fewer walls between the two Decos help most.",
          ],
        };
      }
      if (reason === "backhaul_speed") {
        return {
          title: "Check your Ethernet Backhaul cable connection",
          explanation: `The Ethernet backhaul speed of ${name} is low.`,
          advice: ["Use a Cat5e or better cable and check that it is plugged in firmly."],
        };
      }
      return {
        title: cause?.title ?? "Deco problem",
        explanation: `${c.evidence}.`,
        advice: cause?.tips ?? ["Check this Deco's power and its connection to the main Deco."],
      };
    }

    case "wan_port":
      return {
        title: "Cable Unplugged",
        explanation:
          "The Deco's WAN port has no cable link. That means the cable is loose or broken, or the modem / ONU is off.",
        advice: [
          "Check that the ONU is powered on and its LAN light is on.",
          ...NODE_CAUSES.unplugged!.tips,
        ],
      };

    case "pppoe":
      if (c.id === "onu") {
        const rx = str(c, "rxDbm");
        return reason === "pon_state"
          ? {
              title: "The ONU has no fibre link",
              explanation: `The ONU reports PON state ${str(c, "ponState")}, not O5 (operation). The fibre is not carrying a working link: ${c.evidence}.`,
              advice: [
                "Look for a red or blinking LOS light on the ONU and check the fibre connector.",
                "Restart the ONU, wait two minutes, then run again.",
                "If it stays down, contact your ISP about the fibre line.",
              ],
            }
          : {
              title:
                c.status === "fail"
                  ? "The fibre signal is too weak or too strong"
                  : "The fibre signal is marginal",
              explanation: `The ONU receives ${rx} dBm. ${c.evidence}.`,
              advice: [
                "Check that the fibre connector is clean and fully seated, and the cable is not bent sharply.",
                "If it stays out of range, contact your ISP about the fibre line.",
              ],
            };
      }
      if (reason === "no_reply") {
        return {
          title: "The Deco gets no reply from your ISP",
          explanation:
            "The Deco reports no reply from the PPPoE server and has no WAN IP address. The cause can be the cable between the ONU and the main Deco, the ONU or its fibre line, or the ISP. The Deco can show its WAN port as connected with the cable pulled out, so check the cable too.",
          advice: [
            "Check the cable between the ONU and the main Deco: the ONU's LAN light should be on and the Deco's light should not be red.",
            "Check the ONU: a red or blinking LOS or PON light means no fibre signal. Restart it, wait two minutes, then run again.",
            "If both look fine, contact your ISP.",
          ],
        };
      }
      if (reason === "bad_credentials") {
        return {
          title: "Invalid Username or Password",
          explanation:
            "Your ISP answered and refused the PPPoE login. The account name or password in the Deco is wrong.",
          advice: [
            "Check the PPPoE username and password with your ISP.",
            "Do not retry in a loop: some ISPs lock the account after repeated failures.",
          ],
        };
      }
      if (reason === "no_address") {
        return {
          title: "No WAN IP address",
          explanation: "The Deco has a link but no WAN address, so it cannot reach the internet.",
          advice: ["Check the internet connection type, then contact your ISP if it is correct."],
        };
      }
      return {
        title: "No internet session",
        explanation: `The Deco cannot start a session with your ISP${c.values.message ? ` (${str(c, "message")})` : ""}. Check the cable between the ONU and the main Deco, then the ONU / fibre, then the ISP.`,
        advice: [
          "Check the cable between the ONU and the main Deco: the ONU's LAN light should be on.",
          "Look at the ONU's lights: a red or blinking LOS or PON light means no fibre signal.",
          "Restart the ONU, wait two minutes, then run again.",
          "Contact your ISP to make sure the internet service is working normally.",
        ],
      };

    case "isp_gateway":
      return reason === "deco_isp"
        ? {
            title: "The ISP session is up but the internet is down",
            explanation:
              "The Deco is logged in to your ISP, but the ISP is not carrying traffic. That is an ISP-side problem.",
            advice: [
              "Contact your ISP to make sure the internet service is working normally.",
              'If it just stopped, say: "My internet suddenly stops working."',
            ],
            refs: ["wan_session", "beyond"],
          }
        : {
            title: "The ISP gateway doesn't answer",
            explanation: `${c.evidence}, and nothing beyond it answers either.`,
            advice: ["Check for an ISP outage, then restart the ONU and the main Deco."],
            refs: ["beyond"],
          };

    case "beyond": {
      if (reason === "lossy") {
        return {
          title: "The connection is lossy or slow",
          explanation: `${c.evidence}. Replies are slow or some packets are lost.`,
          advice: [
            "Run again to see whether it is steady.",
            "If it stays bad, the cause is the ISP line or the ONU.",
          ],
        };
      }
      const gateway = by("isp_gateway");
      const gatewayAnswers = gateway?.values.answered === true;
      return gatewayAnswers
        ? {
            title: "ISP upstream problem",
            explanation:
              "The ISP's gateway answers, but none of the public addresses tested do. The fault is past your home line, at the ISP.",
            advice: [
              "Check your ISP's status page or ask a neighbour on the same ISP.",
              "Contact your ISP and tell them the line is up but nothing is reachable.",
            ],
            refs: ["isp_gateway", "tracepath"],
          }
        : by("wan_session")?.status === "pass"
          ? {
              title: "No internet beyond the Deco",
              explanation:
                "The Deco is up and its session looks fine, but none of the public addresses tested answer from this computer.",
              advice: [
                "Check for an ISP outage.",
                "Restart the ONU, then the main Deco, and run again.",
              ],
              refs: ["wan_session", "isp_gateway", "tracepath"],
            }
          : {
              title: "No internet beyond the Deco",
              explanation:
                "None of the public addresses tested answer from this computer, and the Deco's WAN state could not be read, so the cause can't be placed.",
              advice: [
                "Close the Deco app if it is open, then run again so the Deco's status can be read.",
                "Check for an ISP outage and restart the ONU, then the main Deco.",
              ],
              refs: ["router_reads", "wan_session", "isp_gateway", "tracepath"],
            };
    }

    case "dns":
      if (reason === "deco_dns") {
        return {
          title: "DNS isn't working through the Deco",
          explanation: `Addresses can be reached, but names don't resolve through the Deco while a public resolver answers (ISP DNS: ${str(c, "isp")}). The Deco's DNS settings or the ISP's DNS are at fault.`,
          advice: [
            "Check the DNS servers in the Deco's Internet Connection settings.",
            "Try a public DNS (for example 1.1.1.1) there, or switch back to automatic DNS.",
            "Make sure the DNS Servers you have set are available.",
          ],
          refs: ["beyond"],
        };
      }
      if (reason === "dns_dead") {
        return {
          title: "DNS isn't answering",
          explanation:
            "Neither the Deco nor a public resolver resolves names, yet the internet answers a ping. DNS traffic may be blocked.",
          advice: ["Check for a firewall or filter that blocks DNS (port 53) on this network."],
          refs: ["beyond"],
        };
      }
      return {
        title: "Direct DNS is blocked",
        explanation:
          "Names resolve through the Deco but not at the public resolver. Normal browsing works.",
        advice: ["No action needed."],
      };

    case "ipv6":
      return {
        title: "IPv6 isn't working",
        explanation:
          "IPv4 works, but IPv6 is turned on and is not. That is an IPv6 configuration problem or the ISP not providing it.",
        advice: [
          "Check the IPv6 settings against what your ISP says.",
          "If you don't need IPv6, turn it off in Internet Connection → IPv6.",
        ],
      };

    case "path":
      if (c.id === "wan_speed") {
        return {
          title: "Abnormal WAN port speed",
          explanation: `The Deco reports a low WAN link speed (${str(c, "speedMbps") || "unknown"} Mb/s).`,
          advice: [
            "Check your WAN port connection: use a Cat5e or better cable and a Gigabit port on the modem.",
          ],
        };
      }
      return {
        title: "Path MTU is lower than expected",
        explanation: `${c.evidence}. Large packets may be dropped, which makes some sites hang while others work.`,
        advice: [
          "Compare the MTU in the Deco's Internet Connection settings with what your ISP requires.",
        ],
      };
  }
}

const keyChecks = (all: readonly DiagCheck[]) => ({
  router: all.find((c) => c.id === "router_reads"),
  beyond: all.find((c) => c.id === "beyond"),
});

export function decide(checks: readonly DiagCheck[]): Verdict {
  // Stable by layer: checks of one layer keep the order they were gathered in.
  const ordered = checks.toSorted((a, b) => rank(a.layer) - rank(b.layer));
  const hit = ordered.find((c) => c.status === "fail") ?? ordered.find((c) => c.status === "warn");
  if (hit) {
    const t = explain(hit, checks);
    return {
      outcome: hit.status === "fail" ? "problem" : "warning",
      layer: hit.layer,
      title: t.title,
      explanation: t.explanation,
      advice: t.advice,
      evidenceRefs: [hit.id, ...(t.refs ?? []).filter((r) => checks.some((c) => c.id === r))],
    };
  }

  const { router, beyond } = keyChecks(checks);
  if (router?.status === "pass" && beyond?.status === "pass") {
    return {
      outcome: "healthy",
      layer: null,
      title: "Everything checked is working",
      explanation:
        "The Deco is reachable, its WAN link and session are up, and the internet answers from this computer.",
      advice: [],
      evidenceRefs: ["router_reads", "beyond"],
    };
  }

  const missing = checks.filter((c) => c.status === "unknown" || c.status === "unavailable");
  return {
    outcome: "inconclusive",
    layer: null,
    title: "Not enough could be checked to say",
    explanation: `Nothing failed, but ${
      missing.length ? missing.map((c) => c.title).join(", ") : "the key checks"
    } could not be judged.`,
    advice: [
      "Run again in a minute.",
      "If the panel host cannot send a ping, give the container NET_RAW (compose.yaml).",
    ],
    evidenceRefs: missing.map((c) => c.id),
  };
}
