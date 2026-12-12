// Timeclock module (the Replit "Timeclock Pro" app, shown there as "TimeTrack Pro") inside ProTech OS: the app's own
// App.tsx under the /timeclock base path and inside the ProTech OS shell. Kept: its header (now a plain "Timeclock"
// title and the module menu), pages, role guards and bottom bar (floating on phones, docked in the header on
// desktop). ProTech OS sign-in replaces its login and sign-up pages (D-07). The shell owns identity, theme and
// sign-out, so the app's logo, theme switch and avatar were removed (D-41).
import { lazy, Suspense } from "react";
import { Switch, Route, Link, Redirect, Router as WouterRouter } from "wouter";
import { queryClient } from "@/pages/timeclock-app/lib/queryClient";
import { QueryClientProvider } from "@tanstack/react-query";
import { Toaster } from "@/pages/timeclock-app/components/ui/toaster";
import { TooltipProvider } from "@/pages/timeclock-app/components/ui/tooltip";
import { ThemeProvider } from "@/pages/timeclock-app/components/theme-provider";
import { UserMenu } from "@/pages/timeclock-app/components/user-menu";
import { TIMECLOCK_NAV_SLOT } from "@/pages/timeclock-app/components/floating-nav";
import { useQuery } from "@tanstack/react-query";
import { Skeleton } from "@/pages/timeclock-app/components/ui/skeleton";
import { Card, CardContent } from "@/pages/timeclock-app/components/ui/card";
import type { User } from "@shared/schema/timeclock";
import { canAdjustTimes } from "@shared/timeclock/permissions";
import "./timeclock-app.css";

import Dashboard from "@/pages/timeclock-app/pages/dashboard";

const Timesheet = lazy(() => import("@/pages/timeclock-app/pages/timesheet"));
const Calendar = lazy(() => import("@/pages/timeclock-app/pages/calendar"));
const Settings = lazy(() => import("@/pages/timeclock-app/pages/settings"));
const MyRequests = lazy(() => import("@/pages/timeclock-app/pages/my-requests"));
const ReminderAction = lazy(() => import("@/pages/timeclock-app/pages/reminder"));
const AdminProjects = lazy(() => import("@/pages/timeclock-app/pages/admin/projects"));
const AdminReports = lazy(() => import("@/pages/timeclock-app/pages/admin/reports"));
const AdminUsers = lazy(() => import("@/pages/timeclock-app/pages/admin/users"));
const AdminRequests = lazy(() => import("@/pages/timeclock-app/pages/admin/requests"));
const AdminPaychecks = lazy(() => import("@/pages/timeclock-app/pages/admin/paychecks"));
const NotFound = lazy(() => import("@/pages/timeclock-app/pages/not-found"));

function PageLoader() {
  return (
    <div className="flex items-center justify-center min-h-[60vh]">
      <div className="space-y-4 text-center">
        <Skeleton className="h-10 w-10 rounded-full mx-auto" />
        <Skeleton className="h-3 w-24 mx-auto" />
      </div>
    </div>
  );
}

function AppContent() {
  const { data: currentUser, isLoading } = useQuery<User | null>({
    queryKey: ["/api/auth/me"],
    retry: false,
  });

  if (isLoading) {
    return (
      <div className="flex min-h-[60vh] w-full items-center justify-center">
        <div className="space-y-4 text-center">
          <Skeleton className="h-12 w-12 rounded-full mx-auto" />
          <Skeleton className="h-4 w-32" />
        </div>
      </div>
    );
  }

  if (!currentUser) {
    // ProTech OS: people sign in to ProTech OS (D-07). Reaching here means the worker was archived or their
    // Timeclock sign-in was turned off on the Timeclock Users page.
    return (
      <div className="flex min-h-[60vh] items-center justify-center p-4">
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
      <header className="flex items-center justify-between gap-4 p-3 border-b bg-background/95 backdrop-blur supports-[backdrop-filter]:bg-background/60 sticky top-14 z-10">
        <Link href="/" className="shrink-0">
          <h1 className="font-semibold text-lg">Timeclock</h1>
        </Link>
        {/* Desktop: the page's bottom bar docks here (floating-nav.tsx), so it never covers page content. */}
        <div id={TIMECLOCK_NAV_SLOT} className="hidden md:flex flex-1 justify-center min-w-0" />
        <div className="flex items-center gap-2">
          <UserMenu user={currentUser} />
        </div>
      </header>
      {/* Phones: room for the floating bottom bar so it never covers the last rows. */}
      <main className="flex-1 bg-background pb-32 md:pb-0">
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

/** Under /timeclock in ProTech OS; the app's own paths (/, /timesheet, /admin/...) sit below it. */
export const TIMECLOCK_BASE = "/timeclock";

export default function TimeclockApp() {
  return (
    <ThemeProvider defaultTheme="light" storageKey="timetrack-theme">
      <QueryClientProvider client={queryClient}>
        <TooltipProvider>
          <Toaster />
          <WouterRouter base={TIMECLOCK_BASE}>
            <div className="timeclock-app -m-4 sm:-m-6" data-testid="page-timeclock">
              <AppContent />
            </div>
          </WouterRouter>
        </TooltipProvider>
      </QueryClientProvider>
    </ThemeProvider>
  );
}
