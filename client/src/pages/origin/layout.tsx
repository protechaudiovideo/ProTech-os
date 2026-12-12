// Origin's own navigation (Dashboard, Project Builder, Database, Analytics), as the shared module tabs inside the
// ProTech OS shell, which replaces the app's dark sidebar, sign-in and Settings (users and role
// permissions are ProTech OS admin, D-07 / D-14). Database and Analytics need Origin "manage".
import type { ReactNode } from "react";
import { BarChart3, Database, Home, LayoutDashboard } from "lucide-react";
import { ModuleTabs } from "@/components/page-chrome";
import { BrandLogo } from "@/components/brand-logo";
import { useOriginAccess } from "./lib/access";
import "./origin.css";

const NAV = [
  { href: "/origin", label: "Dashboard", icon: Home, manage: false, id: "dashboard" },
  { href: "/origin/project-builder", label: "Project Builder", icon: LayoutDashboard, manage: false, id: "project-builder" },
  { href: "/origin/database", label: "Database", icon: Database, manage: true, id: "database" },
  { href: "/origin/analytics", label: "Analytics", icon: BarChart3, manage: true, id: "analytics" },
];

export function OriginLayout({ children }: { children: ReactNode }) {
  const { canManage } = useOriginAccess();
  return (
    <div className="origin-app">
      <ModuleTabs
        bleed
        label="Origin sections"
        tabs={NAV.map((n) => ({ href: n.href, label: n.label, icon: n.icon, testId: `link-origin-${n.id}`, hidden: n.manage && !canManage, active: n.href === "/origin" ? "exact" : undefined }))}
      />
      {children}
    </div>
  );
}

/** The public shared-project page: no login and no ProTech OS shell (ORG-067). */
export function OriginPublicLayout({ children }: { children: ReactNode }) {
  return (
    <div className="origin-app min-h-svh bg-background px-4 py-6 sm:px-6">
      <div className="mx-auto max-w-4xl">
        <BrandLogo className="mb-6 h-8" />
        {children}
      </div>
    </div>
  );
}
