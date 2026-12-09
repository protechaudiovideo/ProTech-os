// Projects module (the Replit "ProTech Projects" materials checklist) inside ProTech OS. The pages and
// components are the app's own. This wrapper gives them:
//  - the /jobs base path (ProTech OS already uses /projects for the D-Tools project list under Customers);
//  - their own query client and toasts, as the app's App.tsx did;
//  - the app's sidebar items as section tabs, like Sign, because the ProTech OS shell has the main sidebar.
// ProTech OS sign-in, theme and user admin replace the app's landing, login, sign-up, theme toggle and
// User Management pages (D-07).
import { lazy, Suspense, type ReactNode } from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import { Link, Route, Router, Switch, useLocation } from "wouter";
import { BarChart3, BookOpen, FolderKanban, History, RefreshCw, Settings } from "lucide-react";
import { cn } from "@/lib/utils";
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
  const nav = [
    { url: "/", title: "Projects", icon: FolderKanban, show: true },
    { url: "/reports", title: "Reports", icon: BarChart3, show: isReady && isEnabled("reports") },
    { url: "/manuals", title: "Product Manuals", icon: BookOpen, show: isReady && isEnabled("manuals") },
    { url: "/dtools", title: "D-Tools Sync", icon: RefreshCw, show: isReady && isEnabled("dtools") },
    { url: "/settings", title: "Settings", icon: Settings, show: true },
    { url: "/admin/audit", title: "Audit Log", icon: History, show: isAdmin },
  ].filter((n) => n.show);
  const active = (url: string) => (url === "/" ? location === "/" || location.startsWith("/projects/") : location === url || location.startsWith(`${url}/`));
  return (
    <div className="-m-4 sm:-m-6">
      <nav className="flex gap-1 overflow-x-auto border-b bg-background px-3 pb-px sm:px-5" aria-label="Projects sections">
        {nav.map((n) => (
          <Link
            key={n.url}
            href={n.url}
            className={cn("flex items-center gap-2 whitespace-nowrap border-b-2 px-3 py-2.5 text-sm font-medium", active(n.url) ? "border-primary text-foreground" : "border-transparent text-muted-foreground hover:text-foreground")}
            data-testid={`nav-${n.title.toLowerCase().replace(/\s+/g, "-")}`}
          >
            <n.icon className="h-4 w-4" />
            {n.title}
          </Link>
        ))}
      </nav>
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
