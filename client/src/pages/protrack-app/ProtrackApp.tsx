import { TemporaryArchiveProvider } from "./contexts/temporary-archive";
// ProTrack module (the Replit "ProTrack" package tracker) inside ProTech OS: the app's own App.tsx under the
// /protrack base path and inside the ProTech OS shell. Kept: its pages (dashboard, received photos, settings,
// activity log), header, floating phone bar, dialogs and sheet. ProTech OS sign-in replaces its landing (login)
// and register pages (D-07); the theme switch uses the ProTech OS theme.
import { AppOpening as PageLoader } from '@/shell/AppOpening';
import { Home } from './PackageStartup';
import { LoadError } from '@/components/load-error';
import { Switch, Route, Router as WouterRouter } from "wouter";
import { Suspense, lazy } from "react";
import { lazySection, usePreloadSections } from "@/lib/lazy-section";
import { queryClient } from "@/pages/protrack-app/lib/queryClient";
import { QueryClientProvider } from "@tanstack/react-query";
import { TooltipProvider } from "@/components/ui/tooltip";
import { OverlayLayersProvider } from "@/components/ui/overlay-layers";
import { PhotoDialogProvider } from "@/pages/protrack-app/contexts/photo-dialog-context";
import { useAuth } from "@/pages/protrack-app/hooks/useAuth";
import { Camera, ClipboardList, Package, Settings as SettingsIcon, Undo2 } from "lucide-react";
import { useIsPhone } from "@/components/ds/use-phone";
import { ModuleTabs } from "@/components/page-chrome";
import "./protrack-app.css";

const Settings = lazySection(() => import("@/pages/protrack-app/pages/settings"));
const UnassignedPhotos = lazySection(() => import("@/pages/protrack-app/pages/unassigned-photos"));
const AuditLogsPage = lazySection(() => import("@/pages/protrack-app/pages/audit-logs"));
const ReturnDetail = lazy(() => import("./components/return-requests").then(m => ({ default: m.ReturnDetail })));
const ReturnsPage = lazySection(() => import("@/pages/protrack-app/pages/returns"));
/** Fetched in the background once the app is open, so moving between its sections never waits (lib/lazy-section.ts). */
const SECTIONS = [Settings, UnassignedPhotos, AuditLogsPage, ReturnsPage];
const NotFound = lazy(() => import("@/pages/protrack-app/pages/not-found"));

// Commit the requested page first. Only then give idle time to other sections.
function WarmSections() {
  usePreloadSections(SECTIONS);
  return null;
}

function Router() {
  const phone = useIsPhone();
  const { isAuthenticated, isLoading, user, error, refetch } = useAuth();

  if (isLoading) {
    return <PageLoader />;
  }

  if (!isAuthenticated || error) {
    // ProTech OS: people sign in to ProTech OS (D-07); the shell only shows ProTrack to people with access.
    return (
      <div className="min-h-[60dvh] flex items-center justify-center p-4">
        <div data-testid="text-protrack-no-access"><LoadError label="your Package Track profile" error={error} retry={() => void refetch()} /></div>
      </div>
    );
  }

  return (
    <Suspense fallback={<PageLoader />}>
      {/* Keep ProTrack sections inline so phones have one floating row of package actions. */}
      <ModuleTabs
        className="protrack-sections mb-0 bg-background px-2 sm:px-4"
        label="Package Track sections"
        tabs={[
          { href: "/", label: "Packages", icon: Package, testId: "tab-packages" },
          { href: "/returns", label: "Returns", icon: Undo2, testId: "tab-returns" },
          { href: "/photos", label: phone ? "Photos" : "Received photos", icon: Camera, testId: "tab-photos" },
        ]}
        more={[
          { href: "/settings", label: "Settings", icon: SettingsIcon, testId: "link-settings" },
          { href: "/audit-logs", label: "Activity log", icon: ClipboardList, testId: "link-audit-logs", hidden: user?.role !== "admin" },
        ]}
        moreLabel={phone ? "More" : "Settings"}
        moreAriaLabel="Package Track menu"
      />
      <Switch>
          <Route path="/" component={Home} />
          <Route path="/settings" component={Settings} />
          <Route path="/photos" component={UnassignedPhotos} />
          <Route path="/audit-logs" component={AuditLogsPage} />
          <Route path="/returns" component={ReturnsPage} />
          <Route path="/returns/:id">{p => <ReturnDetail id={p.id} />}</Route>
          <Route component={NotFound} />
        </Switch>
      <WarmSections />
    </Suspense>
  );
}

/** Under /protrack in ProTech OS; the app's own paths (/, /settings, /photos, /audit-logs) sit below it. */
export const PROTRACK_BASE = "/protrack";

const PROTRACK_LAYERS = { menu: "z-[310]" };

export default function ProtrackApp() {
  return (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        {/* Menus (labels, status, location) open above the floating bottom bar (z-[200]) and its dialogs. */}
        <OverlayLayersProvider layers={PROTRACK_LAYERS}>
          <PhotoDialogProvider>
            <WouterRouter base={PROTRACK_BASE}>
              <div className="protrack-app -m-4 sm:-m-6" data-testid="page-protrack" data-tap-native>
                <TemporaryArchiveProvider><Router /></TemporaryArchiveProvider>
              </div>
            </WouterRouter>
          </PhotoDialogProvider>
        </OverlayLayersProvider>
      </TooltipProvider>
    </QueryClientProvider>
  );
}
