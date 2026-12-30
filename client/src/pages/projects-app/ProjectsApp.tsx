import { RouteData } from '@/shell/RouteData';
import { AppOpening } from '@/shell/AppOpening';
// Projects module (the Replit "ProTech Projects" materials checklist) inside ProTech OS. The pages and
// components are the app's own. This wrapper gives them:
//  - the /jobs base path (ProTech OS already uses /projects for the project list under Customers);
//  - their own query client, as the app's App.tsx did (toasts use the shell's one toast system, plan 5.11);
//  - the app's sidebar items as section tabs, like Sign, because the ProTech OS shell has the main sidebar.
// ProTech OS sign-in, theme and user admin replace the app's landing, login, sign-up, theme toggle and
// User Management pages (D-07).
import { LoadError } from '@/components/load-error';
import { usePhotoAccess } from "@/pages/photos/data";
import { lazy, Suspense, type ReactNode } from "react";
import { lazySection, usePreloadSections } from "@/lib/lazy-section";
import { QueryClientProvider } from "@tanstack/react-query";
import { Route, Router, Switch, useLocation } from "wouter";
import { ModuleTabs } from "@/components/page-chrome";
import { NotebookPen, BookOpen, FolderKanban, History, Settings } from "lucide-react";
import { queryClient } from "@/pages/projects-app/lib/queryClient";
import { TooltipProvider } from "@/components/ui/tooltip";
import { FeatureRoute } from "@/pages/projects-app/components/feature-gate";
import { useAuth } from "@/pages/projects-app/hooks/use-auth";
import { useFeatureSettings } from "@/pages/projects-app/hooks/use-feature-settings";
import Dashboard from "@/pages/projects-app/pages/dashboard";
import NotFound from "@/pages/projects-app/pages/not-found";
import "./projects-app.css";

const ProjectDetail = lazySection(() => import("@/pages/projects-app/pages/project-detail"));
const AdminSettings = lazySection(() => import("@/pages/projects-app/pages/admin-settings"));
const AdminAudit = lazySection(() => import("@/pages/projects-app/pages/admin-audit"));
const FieldReports = lazySection(() => import("./field-reports/index"));
const Reports = lazySection(() => import("@/pages/projects-app/pages/reports"));
const Manuals = lazySection(() => import("@/pages/projects-app/pages/manuals"));
/** Fetched in the background once the app is open, so moving between its sections never waits (lib/lazy-section.ts). */
const SECTIONS = [ProjectDetail, AdminSettings, AdminAudit, Reports, Manuals];

export const PROJECTS_BASE = "/jobs";

function Sections({ children }: { children: ReactNode }) {
  usePreloadSections(SECTIONS);
  const [location] = useLocation();
  const { user, error, refetch } = useAuth();
  const { isEnabled, isReady } = useFeatureSettings();
  if (error) return <LoadError label="your Projects profile" error={error} retry={() => void refetch()} />;
  const isAdmin = user?.role?.toLowerCase() === "admin";
  // ProTech OS (plan 5.11): the shared module tabs. Settings and the Audit Log are admin pages, so
  // they sit together under a "Settings" menu instead of being top-level tabs.
  const onProjects = location === "/" || location.startsWith("/projects/");
  return (
    <div className="-m-4 sm:-m-6">
      <ModuleTabs
        fixedPhoneTabs={3}
        className="mb-0 bg-background px-2 sm:px-4"
        label="Projects sections"
        tabs={[
          { href: "/", label: "Overview", icon: FolderKanban, testId: "nav-projects", active: onProjects },
          { href: "/field-reports", label: "Reports", icon: NotebookPen, active: location === "/reports" || location === "/field-reports", testId: "nav-reports", hidden: !(isReady && isEnabled("reports")) },
          { href: "/manuals", label: "Product manuals", phoneLabel: "Manuals", icon: BookOpen, testId: "nav-product-manuals", hidden: !(isReady && isEnabled("manuals")) },
        ]}
        moreLabel="Settings"
        more={[
          { href: "/settings", label: "Settings", icon: Settings, testId: "nav-settings" },
          { href: "/admin/audit", label: "Audit log", icon: History, testId: "nav-audit-log", hidden: !isAdmin },
        ]}
      />
      {/* On phones, hidden makes the other axis scrollable. A switch's glass
          canvas can then trap a vertical swipe in a few pixels of overflow.
          Project details also need the window as the desktop room menu's scroll container. */}
      <div className={location.startsWith("/projects/") ? "overflow-x-clip" : "overflow-x-clip md:overflow-x-hidden"}>
        <Suspense fallback={<AppOpening />}>{children}</Suspense>
      </div>
    </div>
  );
}

function Routes({ canSeePhotos }: { canSeePhotos: boolean }) {
  return (
    <Sections>
      <Switch>
        <Route path="/"><Dashboard /></Route>
        <Route path="/projects/:id"><ProjectDetail canSeePhotos={canSeePhotos} /></Route>
        <Route path="/settings"><AdminSettings /></Route>
        <Route path="/admin/audit"><AdminAudit /></Route>
        <Route path="/field-reports"><FeatureRoute feature="reports" featureLabel="Reports"><FieldReports /></FeatureRoute></Route>
        <Route path="/reports"><FeatureRoute feature="reports" featureLabel="Reports"><Reports /></FeatureRoute></Route>
        <Route path="/manuals"><FeatureRoute feature="manuals" featureLabel="Product Manuals"><Manuals /></FeatureRoute></Route>
        <Route><NotFound /></Route>
      </Switch>
    </Sections>
  );
}

export default function ProjectsApp() {
  const { see } = usePhotoAccess();
  return (
    <div className="projects-app" data-testid="page-projects">
      <QueryClientProvider client={queryClient}>
        <TooltipProvider>
          <Router base={PROJECTS_BASE}>
            <Routes canSeePhotos={see} />
          </Router>
        </TooltipProvider>
        <RouteData />
      </QueryClientProvider>
    </div>
  );
}
