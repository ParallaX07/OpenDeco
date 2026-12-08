import { LayoutDashboard, Menu, ShieldCheck, Users, type LucideIcon } from "lucide-react";

// The four sections. Same on the phone tab bar, the rail and the sidebar.
export const sections: {
  to: "/" | "/clients" | "/security" | "/more";
  label: string;
  icon: LucideIcon;
}[] = [
  { to: "/", label: "Overview", icon: LayoutDashboard },
  { to: "/clients", label: "Clients", icon: Users },
  { to: "/security", label: "Security", icon: ShieldCheck },
  { to: "/more", label: "More", icon: Menu },
];
