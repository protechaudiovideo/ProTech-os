// Origin's own navigation (Dashboard, Project Builder, Database, Analytics), shown as tabs inside the
// ProTech OS shell, which replaces the app's dark sidebar, sign-in and Settings (users and role
// permissions are ProTech OS admin, D-07 / D-14). Database and Analytics need Origin "manage".
import type { ReactNode } from "react";
import { Link, useLocation } from "wouter";
import { BarChart3, Database, Home, LayoutDashboard } from "lucide-react";
import { cn } from "@/lib/utils";
import { useOriginAccess } from "./lib/access";
import "./origin.css";

const NAV = [
  { href: "/origin", label: "Dashboard", icon: Home, manage: false, id: "dashboard" },
  { href: "/origin/project-builder", label: "Project Builder", icon: LayoutDashboard, manage: false, id: "project-builder" },
  { href: "/origin/database", label: "Database", icon: Database, manage: true, id: "database" },
  { href: "/origin/analytics", label: "Analytics", icon: BarChart3, manage: true, id: "analytics" },
];

export function OriginLayout({ children }: { children: ReactNode }) {
  const [location] = useLocation();
  const { canManage } = useOriginAccess();
  const active = (href: string) => (href === "/origin" ? location === "/origin" : location === href || location.startsWith(href + "/"));
  return (
    <div className="origin-app">
      <nav className="-mx-1 mb-6 flex gap-1 overflow-x-auto border-b pb-px" aria-label="Origin sections">
        {NAV.filter((n) => !n.manage || canManage).map((n) => (
          <Link
            key={n.href}
            href={n.href}
            className={cn("flex items-center gap-2 whitespace-nowrap border-b-2 px-3 py-2 text-sm font-medium", active(n.href) ? "border-primary text-foreground" : "border-transparent text-muted-foreground hover:text-foreground")}
            data-testid={`link-origin-${n.id}`}
          >
            <n.icon className="h-4 w-4" />{n.label}
          </Link>
        ))}
      </nav>
      {children}
    </div>
  );
}

/** The public shared-project page: no login and no ProTech OS shell (ORG-067). */
export function OriginPublicLayout({ children }: { children: ReactNode }) {
  return (
    <div className="origin-app min-h-svh bg-background px-4 py-6 sm:px-6">
      <div className="mx-auto max-w-4xl">
        <img src="/brand/protech-logo-trim.png" alt="ProTech Audio & Video" className="mb-6 h-8 w-auto" />
        {children}
      </div>
    </div>
  );
}
