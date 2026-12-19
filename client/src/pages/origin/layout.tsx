// Origin's own navigation (Dashboard, Project builder, Database), as the shared module tabs inside the ProTech OS
// shell, which replaces the app's dark sidebar, sign-in and Settings (users and role permissions are ProTech OS
// admin, D-07 / D-14). Database needs Origin "manage". The Analytics page was removed (cut list A7).
import type { ReactNode } from "react";
import { Database, Home, LayoutDashboard } from "lucide-react";
import { ModuleTabs } from "@/components/page-chrome";
import { BrandLogo } from "@/components/brand-logo";
import { useOriginAccess } from "./lib/access";
import { originPath } from "./lib/paths";
import "./origin.css";

const NAV = [
  { href: originPath(), label: "Dashboard", icon: Home, manage: false, id: "dashboard" },
  { href: originPath("project-builder"), label: "Project builder", icon: LayoutDashboard, manage: false, id: "project-builder" },
  { href: originPath("database"), label: "Database", icon: Database, manage: true, id: "database" },
];

export function OriginLayout({ children, header }: { children: ReactNode; header?: ReactNode }) {
  const { canManage } = useOriginAccess();
  return (
    <div className="origin-app">
      <ModuleTabs
        bleed
        label="Origin calculator sections"
        tabs={NAV.map((n) => ({ href: n.href, label: n.label, icon: n.icon, testId: `link-origin-${n.id}`, hidden: n.manage && !canManage, active: n.href === originPath() ? "exact" : undefined }))}
      />
      {header}
      {children}
    </div>
  );
}

/** The public shared-project page: no login and no ProTech OS shell (ORG-067). */
export function OriginPublicLayout({ children }: { children: ReactNode }) {
  return (
    <div className="origin-app min-h-svh bg-background px-4 pb-6 sm:px-6">
      <div className="mx-auto max-w-4xl">
        <div className="top-row mb-6 flex"><BrandLogo className="h-8" /></div>
        {children}
      </div>
    </div>
  );
}
