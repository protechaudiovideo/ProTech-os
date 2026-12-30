import { useState, lazy, Suspense } from "react";
import { useQuery, useMutation } from "@tanstack/react-query";
import { queryClient, apiRequest, timeclockFetch, clockAction, clockActionMessage, OfflineClockAction, useClockBusy } from "@/pages/timeclock-app/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import { TodayStops } from "@/pages/timeclock-app/components/today-stops";
import { ClockInForm } from "@/pages/timeclock-app/components/clock-in-form";
import { ClockOutCard } from "@/pages/timeclock-app/components/clock-out-card";
import { ClockStatusBanner } from "@/pages/timeclock-app/components/clock-status-banner";
import { ClockOutRequestDialog } from "@/pages/timeclock-app/components/clock-out-request-dialog";
import { ManualEntryDialog } from "@/pages/timeclock-app/components/manual-entry-dialog";
import { PtoDialog } from "@/pages/timeclock-app/components/pto-card";
import { FloatingNav } from "@/pages/timeclock-app/components/floating-nav";
import { AppOpening } from "@/shell/AppOpening";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Clock, LogIn, LogOut, CalendarPlus } from "lucide-react";
import { getPayrollDateKey } from "@shared/timeclock/payroll-period";
import { getWeekStart } from "@/pages/timeclock-app/lib/utils";
import type { TimeEntryWithProject, Project, ClockInInput, User, ClockInRequest, ManualEntryInput } from "@shared/schema/timeclock";
import { useRecordDay } from "@/pages/timeclock-app/hooks/use-record-day";
import { PageHeader } from "@/components/page-chrome";

const LateClockInDialog = lazy(() =>
  import("@/pages/timeclock-app/components/late-clock-in-dialog").then(m => ({ default: m.LateClockInDialog }))
);

interface DashboardProps {
  user: User;
}

export default function Dashboard({ user }: DashboardProps) {
  const { toast } = useToast();
  const [lateClockInDialogOpen, setLateClockInDialogOpen] = useState(false);
  const [clockOutAdjustDialogOpen, setClockOutAdjustDialogOpen] = useState(false);
  const [recordDayDialogOpen, setRecordDayDialogOpen] = useState(false);
  const [leaveOpen, setLeaveOpen] = useState(false);
  const canRequestLeave = user.role === "technician" && user.employmentType === "employee";

  // Null unmounts the personal plan and its receipt controls after access
  // is denied. A missing header keeps the normal bell-only fallback.
  const [crewHint, setCrewHint] = useState<{ value: string } | null>();
  const { data: activeShift, isLoading: activeLoading, isError: shiftUnavailable, refetch: retryShift } = useQuery<TimeEntryWithProject | null>({
    queryKey: ["/api/time-entries/active"],
    queryFn: async context => {
      const response = await timeclockFetch("/api/time-entries/active", { credentials: "include" });
      if (!response.ok) {
        if ((response.status === 401 || response.status === 403) && !context.signal.aborted) {
          setCrewHint(null);
          // Drop any in-flight answer too, even if access comes back before it finishes.
          queryClient.removeQueries({ queryKey: ["/api/dispatch", user.id, getPayrollDateKey(new Date())], exact: true });
        }
        throw new Error(`${response.status}: ${(await response.text()) || response.statusText}`);
      }
      const shift = await response.json();
      const value = response.headers.get("X-Crew-Signal");
      // Read signal only after the response. Subscribing to cancellation
      // at mount would restart the shared shift request on a quick remount.
      if (!context.signal.aborted) setCrewHint(value ? { value } : undefined);
      return shift;
    },
    refetchInterval: 10000,
  });

  const { data: projects = [], isLoading: projectsLoading } = useQuery<Project[]>({
    queryKey: ["/api/projects"],
  });

  const { data: pendingRequests = [] } = useQuery<ClockInRequest[]>({
    queryKey: ["/api/clock-in-requests/pending"],
    refetchInterval: 10000,
  });

  const weekStart = getWeekStart(new Date());
  const { data: recentEntries = [] } = useQuery<TimeEntryWithProject[]>({
    queryKey: ["/api/time-entries", weekStart.toISOString()],
    enabled: !activeShift,
  });
  const lastCompletedEntry = !activeShift
    ? recentEntries
        .filter(e => e.clockOutTime)
        .sort((a, b) => new Date(b.clockOutTime!).getTime() - new Date(a.clockOutTime!).getTime())[0] || null
    : null;

  const clockBusy = useClockBusy();
  const clockInMutation = useMutation({
    ...clockAction,
    mutationFn: async (data: ClockInInput): Promise<TimeEntryWithProject> =>
      (await apiRequest("POST", "/api/time-entries/clock-in", data)).json(),
    onSuccess: (entry, variables) => {
      // A slow follow-up read must not offer Start Drive again after a confirmed punch.
      if (entry?.id && entry.clockInTime) {
        queryClient.setQueryData(["/api/time-entries/active"], {
          ...entry, project: projects.find(project => project.id === entry.projectId),
        });
      }
      queryClient.invalidateQueries({ queryKey: ["/api/time-entries"] });
      const hasGps = variables.latitude !== undefined && variables.longitude !== undefined;
      toast({ 
        title: "Clocked in successfully!", 
        description: hasGps 
          ? `Location captured`
          : undefined
      });
    },
    onError: (error: Error) => {
      if (error instanceof OfflineClockAction) return;
      toast({ title: "Couldn’t confirm clock-in", description: clockActionMessage(error), variant: "destructive" });
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: ["/api/time-entries/active"] }),
  });

  const recordDayMutation = useRecordDay(user.role);

  if (activeLoading || projectsLoading) return <AppOpening />;

  return (
    <div className="px-4 pt-3 md:p-6 flex flex-col items-center md:justify-center md:min-h-[60dvh]">
      {/* ProTech OS (D-41): the app's "Welcome back" greeting was removed; the shell shows who is signed in.
          UI-022: the clock-in card has the shared page title like every other page. D-47 clean-up: a status line
          under the title says where the person stands (Clocked out, or Clocked In since 7:42 AM with the job). */}
      <PageHeader className="mb-1 w-full max-w-md" title={activeShift ? "On the clock" : "Clock in"} />
      {activeShift ? <ClockStatusBanner activeShift={activeShift} /> : (
        <p className="mb-3 flex w-full max-w-md items-center gap-1.5 text-[13px] leading-[18px] text-ink-muted" data-testid="text-clock-status">
          <span className="h-2 w-2 shrink-0 rounded-full bg-ink-muted/50" aria-hidden="true" />
          <span className="font-semibold">{shiftUnavailable ? "Shift status unknown" : "Clocked out"}</span>
          <span>· {new Date().toLocaleDateString("en-US", { timeZone: "America/New_York", weekday: "long", month: "short", day: "numeric" })}</span>
        </p>
      )}

      <div className="w-full max-w-md space-y-3">
        {crewHint !== null && <TodayStops projects={projects} workerId={user.id} crewHint={crewHint} />}
        {pendingRequests.length > 0 && (
          <div className="flex items-center gap-2.5 rounded-xl bg-warn-soft px-3 py-2" data-testid="banner-pending-request">
            <Clock className="h-4 w-4 shrink-0 text-warn" />
            <div className="min-w-0">
              <p className="text-[13px] font-semibold leading-[18px] text-ink">
                {pendingRequests.length === 1 ? "Time Change Pending" : `${pendingRequests.length} Time Changes Pending`}
              </p>
              <p className="truncate text-[12px] leading-4 text-ink-muted">
                {pendingRequests.length === 1
                  ? `Request for ${new Date(pendingRequests[0].requestedClockInTime).toLocaleString("en-US", {
                      weekday: "short",
                      month: "short",
                      day: "numeric",
                      hour: "numeric",
                      minute: "2-digit",
                      hour12: true,
                    })} is awaiting approval`
                  : "Awaiting admin approval"}
              </p>
            </div>
          </div>
        )}
        {shiftUnavailable && !activeShift ? (
          <div className="flex items-center justify-between gap-2 text-sm" role="alert">
            Couldn’t verify your shift.
            <Button variant="outline" size="sm" onClick={() => void retryShift()}>Try again</Button>
          </div>
        ) : activeShift ? (
          <ClockOutCard
            activeShift={activeShift}
            projects={projects}
            userRole={user.role}
            onOpenLeave={() => setLeaveOpen(true)}
          />
        ) : (
            <ClockInForm 
              projects={projects}
              userRole={user.role}
              onOpenLeave={() => setLeaveOpen(true)}
              onClockIn={(data) => clockInMutation.mutate(data)}
              isLoading={clockBusy}
              offlineMessage={clockInMutation.error instanceof OfflineClockAction ? clockInMutation.error.message : undefined}
              footerAction={
                <DropdownMenu modal={false}>
                  <DropdownMenuTrigger asChild>
                    <Button
                      variant="ghost"
                      size="sm"
                      inset="compact" tone="brand" className="gap-1.5"
                      data-testid="button-time-change-menu"
                    >
                      <Clock />
                      Time Change
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" className="z-[200]">
                    <DropdownMenuItem
                      onSelect={() => setLateClockInDialogOpen(true)}
                      data-testid="menu-item-late-clock-in"
                    >
                      <LogIn className="h-4 w-4 mr-2" />
                      Adjust Clock-In
                    </DropdownMenuItem>
                    {lastCompletedEntry && (
                      <DropdownMenuItem
                        onSelect={() => setClockOutAdjustDialogOpen(true)}
                        data-testid="menu-item-adjust-clock-out"
                      >
                        <LogOut className="h-4 w-4 mr-2" />
                        Adjust Clock-Out
                      </DropdownMenuItem>
                    )}
                    <DropdownMenuItem
                      onSelect={() => setRecordDayDialogOpen(true)}
                      data-testid="menu-item-record-day"
                    >
                      <CalendarPlus className="h-4 w-4 mr-2" />
                      Record a missed shift
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              }
            />
        )}
      </div>
      {leaveOpen && <PtoDialog userId={user.id} isAdmin={user.role === "admin"} canRequestLeave={canRequestLeave} open={leaveOpen} onOpenChange={setLeaveOpen} />}

      <FloatingNav activeTab="clock-in" isAdmin={user.role === "admin"} canViewReports={user.role === "project_manager"} />
      
      {/* Room to scroll the card clear of the floating phone tab bar. */}
      <div className="h-20" />

      {lateClockInDialogOpen && (
        <Suspense fallback={null}>
          <LateClockInDialog
            open={lateClockInDialogOpen}
            onOpenChange={setLateClockInDialogOpen}
            userRole={user.role}
          />
        </Suspense>
      )}

      {lastCompletedEntry && (
        <ClockOutRequestDialog
          open={clockOutAdjustDialogOpen}
          onOpenChange={setClockOutAdjustDialogOpen}
          timeEntryId={lastCompletedEntry.id}
          originalClockOutTime={lastCompletedEntry.clockOutTime ? new Date(lastCompletedEntry.clockOutTime) : null}
          userRole={user.role}
        />
      )}

      <ManualEntryDialog
        projects={projects}
        userRole={user.role}
        onSubmit={(data) => recordDayMutation.mutate(data)}
        isLoading={recordDayMutation.isPending}
        open={recordDayDialogOpen}
        onOpenChange={setRecordDayDialogOpen}
      />
    </div>
  );
}
