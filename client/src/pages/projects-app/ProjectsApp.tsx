// Projects module (the Replit "ProTech Projects" materials checklist) inside ProTech OS. The pages and
// components are the app's own. This wrapper gives them:
//  - the /jobs base path (ProTech OS already uses /projects for the D-Tools project list under Customers);
//  - their own query client and toasts, as the app's App.tsx did;
//  - the app's sidebar items as section tabs, like Sign, because the ProTech OS shell has the main sidebar.
// ProTech OS sign-in, theme and user admin replace the app's landing, login, sign-up, theme toggle and
// User Management pages (D-07).
import { lazy, Suspense, type ReactNode } from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import { Route, Router, Switch, useLocation } from "wouter";
import { ModuleTabs } from "@/components/page-chrome";
import { BarChart3, BookOpen, FolderKanban, History, RefreshCw, Settings } from "lucide-react";
import { queryClient } from "@/pages/projects-app/lib/queryClient";
import { Toaster } from "@/pages/projects-app/components/ui/toaster";
import { TooltipProvider } from "@/pages/projects-app/components/ui/tooltip";
import { Skeleton } from "@/pages/projects-app/components/ui/skeleton";
import { FeatureRoute } from "@/pages/projects-app/components/feature-gate";
import { useAuth } from "@/pages/projects-app/hooks/use-auth";
import { useFeatureSettings } from "@/pages/projects-app/hooks/use-feature-settings";
import Dashboard from "@/pages/projects-app/pages/dashboard";
import NotFound from "@/pages/projects-app/pages/not-found";
import "./projects-app.css";

const ProjectDetail = lazy(() => import("@/pages/projects-app/pages/project-detail"));
const AdminSettings = lazy(() => import("@/pages/projects-app/pages/admin-settings"));
const AdminAudit = lazy(() => import("@/pages/projects-app/pages/admin-audit"));
const Reports = lazy(() => import("@/pages/projects-app/pages/reports"));
const DToolsSync = lazy(() => import("@/pages/projects-app/pages/dtools-sync"));
const Manuals = lazy(() => import("@/pages/projects-app/pages/manuals"));

export const PROJECTS_BASE = "/jobs";

function PageLoader() {
  return (
    <div className="flex items-center justify-center p-12">
      <div className="flex flex-col items-center gap-3">
        <Skeleton className="h-8 w-48" />
        <Skeleton className="h-4 w-32" />
      </div>
    </div>
  );
}

function Sections({ children }: { children: ReactNode }) {
  const [location] = useLocation();
  const { user } = useAuth();
  const { isEnabled, isReady } = useFeatureSettings();
  const isAdmin = user?.role?.toLowerCase() === "admin";
  // ProTech OS (plan 5.11): the shared module tabs. Settings, D-Tools Sync and the Audit Log are admin pages, so
  // they sit together under a "Settings" menu instead of being top-level tabs.
  const onProjects = location === "/" || location.startsWith("/projects/");
  return (
    <div className="-m-4 sm:-m-6">
      <ModuleTabs
        className="mb-0 bg-background px-2 sm:px-4"
        label="Projects sections"
        tabs={[
          { href: "/", label: "Projects", icon: FolderKanban, testId: "nav-projects", active: onProjects },
          { href: "/reports", label: "Reports", icon: BarChart3, testId: "nav-reports", hidden: !(isReady && isEnabled("reports")) },
          { href: "/manuals", label: "Product Manuals", icon: BookOpen, testId: "nav-product-manuals", hidden: !(isReady && isEnabled("manuals")) },
        ]}
        moreLabel="Settings"
        more={[
          { href: "/settings", label: "Settings", icon: Settings, testId: "nav-settings" },
          { href: "/dtools", label: "D-Tools Sync", icon: RefreshCw, testId: "nav-d-tools-sync", hidden: !(isReady && isEnabled("dtools")) },
          { href: "/admin/audit", label: "Audit Log", icon: History, testId: "nav-audit-log", hidden: !isAdmin },
        ]}
      />
      <div className="overflow-x-hidden">
        <Suspense fallback={<PageLoader />}>{children}</Suspense>
      </div>
    </div>
  );
}

function Routes() {
  return (
    <Sections>
      <Switch>
        <Route path="/"><Dashboard /></Route>
        <Route path="/projects/:id"><ProjectDetail /></Route>
        <Route path="/settings"><AdminSettings /></Route>
        <Route path="/admin/audit"><AdminAudit /></Route>
        <Route path="/reports"><FeatureRoute feature="reports" featureLabel="Reports"><Reports /></FeatureRoute></Route>
        <Route path="/dtools"><FeatureRoute feature="dtools" featureLabel="D-Tools Sync"><DToolsSync /></FeatureRoute></Route>
        <Route path="/manuals"><FeatureRoute feature="manuals" featureLabel="Product Manuals"><Manuals /></FeatureRoute></Route>
        <Route><NotFound /></Route>
      </Switch>
    </Sections>
  );
}

export default function ProjectsApp() {
  return (
    <div className="projects-app" data-testid="page-projects">
      <QueryClientProvider client={queryClient}>
        <TooltipProvider>
          <Toaster />
          <Router base={PROJECTS_BASE}>
            <Routes />
          </Router>
        </TooltipProvider>
      </QueryClientProvider>
    </div>
  );
}
