import { createFileRoute } from "@tanstack/react-router";
import { TabTitle } from "@/components/PageHeader";
import { MenuCard } from "@/features/more/MenuList";
import { Bug, Fingerprint, Globe, Info, ScanSearch, ShieldCheck } from "lucide-react";
import type { MenuItem } from "@/features/more/menu";

export const Route = createFileRoute("/_app/security")({ component: Security });

// Protection status is planned; the app's cloud services are not available locally.
const rows: MenuItem[] = [
  { id: "security-status", title: "Protection status", icon: ShieldCheck, status: "coming" },
  { id: "security-scan", title: "Security Scan", icon: ScanSearch, status: "unavailable" },
  { id: "public-ip-lookup", title: "Public IP Lookup", icon: Globe, status: "unavailable" },
  { id: "mac-lookup", title: "MAC Lookup", icon: Fingerprint, status: "unavailable" },
  { id: "antivirus", title: "Antivirus", icon: Bug, status: "unavailable" },
];

function Security() {
  return (
    <div className="max-w-160">
      <TabTitle>Security</TabTitle>
      <MenuCard items={rows} label="Security" links={false} />
      <p className="mt-3 flex items-start gap-2 px-1 text-[13px] text-ink-muted">
        <Info className="mt-0.5 size-4 shrink-0" aria-hidden />
        The scans and lookups use TP-Link's cloud, which the panel never contacts.
      </p>
    </div>
  );
}
