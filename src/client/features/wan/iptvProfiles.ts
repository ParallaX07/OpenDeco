// The Deco app's ISP profile list for IPTV/VLAN (official 3.10.795,
// vlan/repository/bo/EnumVLANMode). Facts only, for looking VLAN IDs up: the panel
// never writes them. `internet` and `iptv` are "VLAN ID/priority".
export type IptvProfile = { name: string; internet?: string; iptv?: string };

const p = (name: string, internet?: string, iptv?: string): IptvProfile => ({
  name,
  internet,
  iptv,
});

export const IPTV_PROFILE_GROUPS: { country: string; profiles: IptvProfile[] }[] = [
  { country: "America", profiles: [p("CenturyLink Fiber", "201/0")] },
  {
    country: "Australia",
    profiles: [
      p("HFC Network", "100/0"),
      p("LBN Network", "10/0"),
      p("NBN", "100/0"),
      p("TPG Network", "2/0"),
    ],
  },
  {
    country: "Malaysia",
    profiles: [
      p("Celcom", "101/0"),
      p("CELCOM EAST(BIZ)", "601/0"),
      p("CELCOM WEST(BIZ)", "626/0"),
      p("CELCOM WEST(HOME)", "623/0"),
      p("Digi-ALLO", "1600/0"),
      p("Digi-CTS", "150/0"),
      p("Digi-DIGI", "1001/0"),
      p("Digi-SACOFA", "1000/0"),
      p("Digi-TIME", "221/0"),
      p("Digi-TM", "629/0"),
      p("Maxis 1", "621/0", "823/0"),
      p("Maxis 2", "11/0", "17/0"),
      p("TM Unifi", "500/0", "600/0"),
    ],
  },
  { country: "New Zealand", profiles: [p("UFB/Spark fibre", "10/0")] },
  { country: "Philippines", profiles: [p("PLDT", "1030/0", "bridge")] },
  { country: "Portugal", profiles: [p("MEO", "12/0"), p("Vodafone", "100/0", "105/0")] },
  { country: "Singapore", profiles: [p("Singtel", "10/0", "20/4")] },
  { country: "Vietnam", profiles: [p("Viettel", "35/0", "36/4")] },
  { country: "Other", profiles: [p("Bridge"), p("Custom")] },
];

export function profileVlans({ name, internet, iptv }: IptvProfile): string {
  if (name === "Bridge") return "IPTV in bridge mode";
  if (name === "Custom") return "VLAN IDs typed by hand";
  return [`Internet ${internet}`, iptv && `IPTV ${iptv}`].filter(Boolean).join(" · ");
}

// Names the app uses that are neither ours nor "<country>-<ours>".
const APP_ALIASES: Record<string, string> = {
  "new zealand ufb/spark fibre": "UFB/Spark fibre",
  "new zealand ufb": "UFB/Spark fibre",
  "malaysia-unifi": "TM Unifi",
  "malaysia-celcom east(home)": "Celcom",
};

// The listed profile the Deco names, or null. The app's names may carry the country
// ("Malaysia-Maxis 1").
export function activeProfile(profile: string | null): string | null {
  const wanted = profile?.toLowerCase();
  if (wanted && APP_ALIASES[wanted]) return APP_ALIASES[wanted];
  for (const g of IPTV_PROFILE_GROUPS) {
    const hit = g.profiles.find((x) =>
      [x.name, `${g.country}-${x.name}`].some((n) => n.toLowerCase() === wanted),
    );
    if (hit) return hit.name;
  }
  return null;
}
