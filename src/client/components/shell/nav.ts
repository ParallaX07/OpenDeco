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

// Screens laid out in columns. Every other page is one reading column.
const WIDE_PAGES = ["/", "/clients", "/more/monthly-report"];

// Includes the 32px gutters: 44rem of content, or 80rem on wide pages.
export const pageWidth = (path: string) =>
  WIDE_PAGES.includes(path) ? "max-w-[84rem]" : "max-w-[48rem]";
