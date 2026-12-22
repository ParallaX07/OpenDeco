import { LayoutDashboard, Menu, Users, type LucideIcon } from "lucide-react";

// The three sections. Same on the phone tab bar, the rail and the sidebar.
export const sections: {
  to: "/" | "/clients" | "/more";
  label: string;
  icon: LucideIcon;
}[] = [
  { to: "/", label: "Overview", icon: LayoutDashboard },
  { to: "/clients", label: "Clients", icon: Users },
  { to: "/more", label: "More", icon: Menu },
];
