// The Deco app's own wording for offline causes and PPPoE errors, so the verdict
// reads like the app. Source: docs/protocol/diagnostics.md 1.1 and 1.3 (facts
// from the app's strings; no code copied). Titles marked "ours" are not the app's.

export type NodeCause = { title: string; tips: string[] };

// `inet_error_msg` -> the app's title and tips (router mode).
export const NODE_CAUSES: Readonly<Record<string, NodeCause>> = {
  unplugged: {
    title: "Cable Unplugged",
    tips: [
      "Check if the main Deco is connected to your modem or an Ethernet outlet.",
      "Connect a PC to your modem to verify if the modem and the Ethernet cable work properly.",
      "Make sure the cable is securely connected, then reboot the main Deco.",
    ],
  },
  fixed_wan_port_unplugged: {
    title: "Ethernet cable is not connected properly.",
    tips: ["Connect the Ethernet cable to the Deco's WAN port."],
  },
  disconnected: {
    title: "We couldn't find the Deco",
    tips: [
      "Make sure this Deco is powered on.",
      "Move this Deco closer to a Deco that you've already set up, then check internet status in dashboard.",
    ],
  },
  plc: {
    title: "We couldn't find the Deco",
    tips: [
      "Make sure this Deco is powered on.",
      "Move this Deco closer to a Deco that you've already set up, then check internet status in dashboard.",
    ],
  },
  disconnected_master: {
    title: "Main Deco is offline",
    tips: ["Make sure the main Deco is powered on and plugged in, then check again."],
  },
  weak: {
    title: "Unstable Connection",
    tips: ["This Deco's connection is unstable. Move it closer to another Deco."],
  },
  low_connection: {
    title: "Unstable Connection",
    tips: ["This Deco's connection is unstable. Move it closer to another Deco."],
  },
  loop: {
    title: "Network loop detected",
    tips: ["Unplug the cable that links two ports of the same network."],
  },
  loop_lan: {
    title: "Network loop detected",
    tips: ["Unplug the cable that links two ports of the same network."],
  },
  // ours: the app has no title for it (it falls to "Unknown error").
  isolated: {
    title: "Deco is cut off from the mesh",
    tips: ["Check this Deco's power and move it closer to another Deco."],
  },
};

// PPPoE `ipv4.error_code` -> the app's message (InternetConnectionSettingFragment).
export const PPPOE_ERRORS: Readonly<Record<number, string>> = {
  [-2101]: "Invalid Username or Password.",
  [-2102]: "Unable to connect. Try again later or contact your ISP.",
  [-2103]: "PPPoE connection timed out. Try again later.",
  [-2104]: "Something went wrong with your PPPoE connection. Try again later.",
};
export const PPPOE_OTHER_ERROR = "Something went wrong. Try again later.";
export const pppoeErrorText = (code: number): string => PPPOE_ERRORS[code] ?? PPPOE_OTHER_ERROR;

// The PPPoE server did not answer: the error code and the main Deco's `inet_error_msg`.
export const PPPOE_NO_REPLY = -2103;
export const PPPOE_NO_REPLY_MSG = "without_ip_pppoe_not_respond";

// The PPPoE account is wrong: a retry cannot help.
export const PPPOE_BAD_CREDENTIALS = -2101;

// The app's signal wording (ClientDetailActivity.c3): 3 Strong, 2 Medium, else Weak.
export const SIGNAL_WORDS = { strong: "Strong", medium: "Medium", weak: "Weak" } as const;
