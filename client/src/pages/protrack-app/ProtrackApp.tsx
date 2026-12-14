// ProTrack module (the Replit "ProTrack" package tracker) inside ProTech OS, under /protrack and inside the shell.
// D-45 redesign: Packages (/), Returns (/returns) and Received photos (/photos) are phone-first screens on the design
// system; the module tab strip and the phone's floating Active/Processed pill gave way to the Active / Processed /
// Returns switch on the pages and the "ProTrack menu" (Received photos, Settings, Activity log). Settings and the
// activity log keep their screens with a way back to Packages. ProTech OS sign-in replaces the app's own login (D-07).
import { Switch, Route, Router as WouterRouter, Link, useLocation } from "wouter";
import { Suspense, lazy } from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import { ChevronLeft, Package } from "lucide-react";
import { queryClient } from "@/pages/protrack-app/lib/queryClient";
import { TooltipProvider } from "@/components/ui/tooltip";
import { useAuth } from "@/pages/protrack-app/hooks/useAuth";
import "./protrack-app.css";

const Home = lazy(() => import("@/pages/protrack-app/pages/home"));
const Settings = lazy(() => import("@/pages/protrack-app/pages/settings"));
const UnassignedPhotos = lazy(() => import("@/pages/protrack-app/pages/unassigned-photos"));
const AuditLogsPage = lazy(() => import("@/pages/protrack-app/pages/audit-logs"));
const ReturnsPage = lazy(() => import("@/pages/protrack-app/pages/returns"));
const NotFound = lazy(() => import("@/pages/protrack-app/pages/not-found"));

function PageLoader() {
  return (
    <div className="flex min-h-[60dvh] items-center justify-center">
      <div className="flex flex-col items-center gap-3">
        <div className="flex size-12 animate-pulse items-center justify-center rounded-xl bg-brand-soft text-brand-ink">
          <Package className="size-6" aria-hidden />
        </div>
        <p className="text-small text-ink-muted">Loading…</p>
      </div>
    </div>
  );
}

/** Settings and the activity log: their own screens (with their own gutters), and a way back to Packages. */
function Subpage({ children }: { children: React.ReactNode }) {
  return (
    <div className="-m-4 sm:-m-6">
      <div className="container mx-auto max-w-3xl px-4 pt-3">
        <Link href="/" className="-ml-2 inline-flex min-h-10 items-center gap-0.5 rounded-lg px-2 text-[15px] font-medium text-brand hover:bg-brand-soft" data-testid="link-back-packages">
          <ChevronLeft className="size-5" aria-hidden />Packages
        </Link>
      </div>
      {children}
    </div>
  );
}

function Router() {
  const { isAuthenticated, isLoading } = useAuth();
  const [location] = useLocation();

  if (isLoading) return <PageLoader />;
  if (!isAuthenticated) {
    // ProTech OS: people sign in to ProTech OS (D-07); the shell only shows ProTrack to people with access.
    return (
      <div className="flex min-h-[60dvh] items-center justify-center p-4">
        <p className="text-ink-muted" data-testid="text-protrack-no-access">ProTrack could not load your account. Reload the page or sign in again.</p>
      </div>
    );
  }

  const sub = location === "/settings" || location === "/audit-logs";
  return (
    <Suspense fallback={<PageLoader />}>
      {sub ? (
        <Subpage>
          <Switch>
            <Route path="/settings" component={Settings} />
            <Route path="/audit-logs" component={AuditLogsPage} />
          </Switch>
        </Subpage>
      ) : (
        <Switch>
          <Route path="/" component={Home} />
          <Route path="/photos" component={UnassignedPhotos} />
          <Route path="/returns" component={ReturnsPage} />
          <Route component={NotFound} />
        </Switch>
      )}
    </Suspense>
  );
}

/** Under /protrack in ProTech OS; the app's own paths (/, /returns, /photos, /settings, /audit-logs) sit below it. */
export const PROTRACK_BASE = "/protrack";

export default function ProtrackApp() {
  return (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <WouterRouter base={PROTRACK_BASE}>
          <div className="protrack-app" data-testid="page-protrack" data-tap-native>
            <Router />
          </div>
        </WouterRouter>
      </TooltipProvider>
    </QueryClientProvider>
  );
}
