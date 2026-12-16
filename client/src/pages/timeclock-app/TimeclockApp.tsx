// Timeclock module (the Replit "Timeclock Pro" app, shown there as "TimeTrack Pro") inside ProTech OS: the app's own
// App.tsx under the /timeclock base path and inside the ProTech OS shell. Kept: its pages and role guards; its header,
// module menu and bottom bar became the shared module tabs (plan 5.11). ProTech OS sign-in replaces its login and sign-up pages (D-07). The shell owns identity, theme and
// sign-out, so the app's logo, theme switch and avatar were removed (D-41).
import { lazy, Suspense } from "react";
import { lazySection, usePreloadSections } from "@/lib/lazy-section";
import { Switch, Route, Redirect, Router as WouterRouter } from "wouter";
import { BarChart3, Calendar as CalendarIcon, ClipboardCheck, ClipboardList, Clock, FileBarChart, FileText, FolderKanban, Receipt, Settings as Settings2, Users } from "lucide-react";
import { ModuleTabs, type TabLinkComponent } from "@/components/page-chrome";
import { getQueryFn, queryClient } from "@/pages/timeclock-app/lib/queryClient";
import { LoadError } from "@/components/load-error";
import { QueryClientProvider } from "@tanstack/react-query";
import { TooltipProvider } from "@/components/ui/tooltip";
import { OverlayLayersProvider } from "@/components/ui/overlay-layers";
import { useQuery } from "@tanstack/react-query";
import { Skeleton } from "@/components/ui/skeleton";
import { Card, CardContent } from "@/components/ui/card";
import type { User } from "@shared/schema/timeclock";
import { canAdjustTimes } from "@shared/timeclock/permissions";
import "./timeclock-app.css";

import Dashboard from "@/pages/timeclock-app/pages/dashboard";

const Timesheet = lazySection(() => import("@/pages/timeclock-app/pages/timesheet"));
const Calendar = lazySection(() => import("@/pages/timeclock-app/pages/calendar"));
const Settings = lazySection(() => import("@/pages/timeclock-app/pages/settings"));
const MyRequests = lazySection(() => import("@/pages/timeclock-app/pages/my-requests"));
const ReminderAction = lazy(() => import("@/pages/timeclock-app/pages/reminder"));
const AdminProjects = lazySection(() => import("@/pages/timeclock-app/pages/admin/projects"));
const AdminReports = lazySection(() => import("@/pages/timeclock-app/pages/admin/reports"));
const AdminUsers = lazySection(() => import("@/pages/timeclock-app/pages/admin/users"));
const AdminRequests = lazySection(() => import("@/pages/timeclock-app/pages/admin/requests"));
const AdminPaychecks = lazySection(() => import("@/pages/timeclock-app/pages/admin/paychecks"));
/** Fetched in the background once the app is open, so moving between its sections never waits (lib/lazy-section.ts). */
const SECTIONS = [Timesheet, Calendar, Settings, MyRequests, AdminProjects, AdminReports, AdminUsers, AdminRequests, AdminPaychecks];
const NotFound = lazy(() => import("@/pages/timeclock-app/pages/not-found"));

function PageLoader() {
  return (
    <div className="flex items-center justify-center min-h-[60dvh]">
      <div className="space-y-4 text-center">
        <Skeleton className="h-10 w-10 rounded-full mx-auto" />
        <Skeleton className="h-3 w-24 mx-auto" />
      </div>
    </div>
  );
}

// Claim the existing bar even before the worker profile arrives. No links or
// role-specific destinations are available during the access check.
const LoadingSlot: TabLinkComponent = ({ className }) => (
  <span aria-hidden="true" className={className}>
    <Skeleton className="h-4 w-12 rounded-full" />
  </span>
);

function AppContent() {
  usePreloadSections(SECTIONS);
  const { data: currentUser, isPending, fetchStatus, error, refetch } = useQuery<User | null>({
    queryKey: ["/api/auth/me"],
    queryFn: getQueryFn<User | null>({ on401: "returnNull" }),
    retry: false,
  });

  if (isPending) {
    return (
      <>
      <ModuleTabs
        label="Timeclock sections"
        className="mb-0 bg-background px-2 sm:px-4"
        linkComponent={LoadingSlot}
        tabs={[0, 1, 2, 3].map(i => ({ href: `#loading-${i}`, label: 'Loading', active: false }))}
      />
      <div role="status" className="flex min-h-[60dvh] w-full items-center justify-center">
        <div className="space-y-4 text-center">
          <Skeleton className="h-12 w-12 rounded-full mx-auto" />
          <span className="block text-sm text-muted-foreground">{fetchStatus === 'paused' ? 'You’re offline. Timeclock will open when you reconnect.' : 'Opening Timeclock…'}</span>
        </div>
      </div>
      </>
    );
  }

  if (error) {
    return <div className="p-4"><LoadError label="Time Clock" error={error} retry={() => void refetch()} /></div>;
  }

  if (!currentUser) {
    // ProTech OS: people sign in to ProTech OS (D-07). Reaching here means the worker was archived or their
    // Timeclock sign-in was turned off on the Timeclock Users page.
    return (
      <div className="flex min-h-[60dvh] items-center justify-center p-4">
        <Card className="max-w-md w-full">
          <CardContent className="py-8 text-center space-y-2">
            <p className="font-medium" data-testid="text-timeclock-no-access">Timeclock is turned off for your account.</p>
            <p className="text-sm text-muted-foreground">Ask an admin to reactivate you on the Timeclock Users page.</p>
          </CardContent>
        </Card>
      </div>
    );
  }

  return (
    <div className="flex flex-col min-h-[calc(100svh-3.5rem)] w-full">
      <TimeclockTabs user={currentUser} />
      <main className="flex-1 bg-background pb-8">
        <Suspense fallback={<PageLoader />}>
          <Switch>
            <Route path="/">
              <Dashboard user={currentUser} />
            </Route>
            <Route path="/timesheet">
              <Timesheet user={currentUser} />
            </Route>
            <Route path="/calendar">
              <Calendar user={currentUser} />
            </Route>
            <Route path="/settings">
              <Settings user={currentUser} />
            </Route>
            <Route path="/my-requests" component={MyRequests} />
            <Route path="/reminder" component={ReminderAction} />
            <Route path="/admin/reports">
              {canAdjustTimes(currentUser.role ?? undefined) ? <AdminReports user={currentUser} /> : <Redirect to="/" />}
            </Route>
            <Route path="/admin/projects">
              {currentUser.role === "admin" ? <AdminProjects /> : <Redirect to="/" />}
            </Route>
            <Route path="/admin/users">
              {currentUser.role === "admin" ? <AdminUsers /> : <Redirect to="/" />}
            </Route>
            <Route path="/admin/requests">
              {currentUser.role === "admin" ? <AdminRequests /> : <Redirect to="/" />}
            </Route>
            <Route path="/admin/paychecks">
              {currentUser.role === "admin" ? <AdminPaychecks /> : <Redirect to="/" />}
            </Route>
            <Route component={NotFound} />
          </Switch>
        </Suspense>
      </main>
    </div>
  );
}

/**
 * ProTech OS (plan 5.11): the shared module tabs replace the "Timeclock" title bar, the floating bottom pill (it
 * covered the timesheet table) and the "⋯" module menu. The admin pages, My requests and Settings sit in the
 * Settings menu at the end of the row.
 */
function TimeclockTabs({ user }: { user: User }) {
  const isAdmin = user.role === "admin";
  const canViewReports = canAdjustTimes(user.role ?? undefined);
  const reportsTab = isAdmin || user.role === "project_manager";
  return (
    <ModuleTabs
      className="mb-0 bg-background px-2 sm:px-4"
      label="Timeclock sections"
      tabs={[
        { href: "/", label: "Clock in", icon: Clock, testId: "nav-clock-in", active: "exact" },
        { href: "/timesheet", label: "Timesheets", icon: FileText, testId: "nav-timesheets" },
        reportsTab
          ? { href: "/admin/reports", label: "Reports", icon: BarChart3, testId: "nav-reports" }
          : { href: "/calendar", label: "Calendar", icon: CalendarIcon, testId: "nav-calendar" },
      ]}
      moreLabel="Settings"
      moreAriaLabel="Timeclock menu"
      moreTestId="button-user-menu"
      more={[
        { href: "/admin/projects", label: "Timeclock projects", icon: FolderKanban, testId: "menu-item-admin-projects", hidden: !isAdmin, group: "Admin" },
        { href: "/admin/users", label: "Timeclock users", icon: Users, testId: "menu-item-admin-users", hidden: !isAdmin, group: "Admin" },
        { href: "/admin/paychecks", label: "Paychecks", icon: Receipt, testId: "menu-item-admin-paychecks", hidden: !isAdmin, group: "Admin" },
        { href: "/admin/requests", label: "Requests", icon: ClipboardList, testId: "menu-item-admin-requests", hidden: !isAdmin, group: "Admin" },
        { href: "/admin/reports", label: "Reports", icon: FileBarChart, testId: "menu-item-project-manager-reports", hidden: isAdmin || !canViewReports || reportsTab },
        { href: "/my-requests", label: "My requests", icon: ClipboardCheck, testId: "menu-item-my-requests", hidden: isAdmin },
        { href: "/settings", label: "Settings", icon: Settings2, testId: "menu-item-settings" },
      ]}
    />
  );
}

/** Under /timeclock in ProTech OS; the app's own paths (/, /timesheet, /admin/...) sit below it. */
export const TIMECLOCK_BASE = "/timeclock";

const TIMECLOCK_LAYERS = { overlay: "z-[300]", dialog: "z-[301]", menu: "z-[400]", fitVisualViewport: true };

export default function TimeclockApp() {
  return (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        {/* The app's dialogs open above its floating nav (z-[200]), and lists inside them above the dialogs; on
            phones they stay in the part of the screen above the keyboard. */}
        <OverlayLayersProvider layers={TIMECLOCK_LAYERS}>
          <WouterRouter base={TIMECLOCK_BASE}>
            <div className="timeclock-app -m-4 sm:-m-6" data-testid="page-timeclock">
              <AppContent />
            </div>
          </WouterRouter>
        </OverlayLayersProvider>
      </TooltipProvider>
    </QueryClientProvider>
  );
}
