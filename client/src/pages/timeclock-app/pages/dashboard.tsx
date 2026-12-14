import { useState, lazy, Suspense } from "react";
import { useQuery, useMutation } from "@tanstack/react-query";
import { queryClient, apiRequest } from "@/pages/timeclock-app/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import { ClockInForm } from "@/pages/timeclock-app/components/clock-in-form";
import { ClockOutCard } from "@/pages/timeclock-app/components/clock-out-card";
import { ClockStatusBanner } from "@/pages/timeclock-app/components/clock-status-banner";
import { ClockOutRequestDialog } from "@/pages/timeclock-app/components/clock-out-request-dialog";
import { ManualEntryDialog } from "@/pages/timeclock-app/components/manual-entry-dialog";
import { PtoDialog } from "@/pages/timeclock-app/components/pto-card";
import { Skeleton } from "@/components/ui/skeleton";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Clock, LogIn, LogOut, CalendarPlus } from "lucide-react";
import { getWeekStart, formatTime, formatDate, isSameDay, getLocationLabel } from "@/pages/timeclock-app/lib/utils";
import type { TimeEntryWithProject, Project, ClockInInput, User, ClockInRequest, ManualEntryInput } from "@shared/schema/timeclock";
import { useRecordDay } from "@/pages/timeclock-app/hooks/use-record-day";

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

  const { data: activeShift, isLoading: activeLoading } = useQuery<TimeEntryWithProject | null>({
    queryKey: ["/api/time-entries/active"],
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

  const clockInMutation = useMutation({
    mutationFn: (data: ClockInInput) => apiRequest("POST", "/api/time-entries/clock-in", data),
    onSuccess: (_, variables) => {
      queryClient.invalidateQueries({ queryKey: ["/api/time-entries"] });
      queryClient.invalidateQueries({ queryKey: ["/api/time-entries/active"] });
      const hasGps = variables.latitude !== undefined && variables.longitude !== undefined;
      toast({ 
        title: "Clocked in successfully!", 
        description: hasGps 
          ? `Location captured: ${variables.latitude!.toFixed(5)}, ${variables.longitude!.toFixed(5)}`
          : undefined
      });
    },
    onError: (error: Error) => {
      toast({ title: "Failed to clock in", description: error.message, variant: "destructive" });
    },
  });

  const clockOutMutation = useMutation({
    mutationFn: (notes?: string) => apiRequest("POST", "/api/time-entries/clock-out", { notes }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/time-entries"] });
      queryClient.invalidateQueries({ queryKey: ["/api/time-entries/active"] });
      toast({ title: "Clocked out successfully!" });
    },
    onError: (error: Error) => {
      toast({ title: "Failed to clock out", description: error.message, variant: "destructive" });
    },
  });

  const recordDayMutation = useRecordDay(user.role);

  if (activeLoading || projectsLoading) {
    return (
      <div className="mx-auto w-full max-w-md px-4 pt-4">
        <Skeleton className="h-[400px] w-full rounded-xl" />
      </div>
    );
  }

  const timeChangeMenu = (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <Button variant="outline" size="sm" className="min-h-9 gap-1.5" data-testid="button-time-change-menu">
          <Clock className="h-4 w-4" />
          Time change
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="z-[200]">
        <DropdownMenuItem onSelect={() => setLateClockInDialogOpen(true)} data-testid="menu-item-late-clock-in">
          <LogIn className="h-4 w-4 mr-2" />
          Adjust clock-in
        </DropdownMenuItem>
        {lastCompletedEntry && (
          <DropdownMenuItem onSelect={() => setClockOutAdjustDialogOpen(true)} data-testid="menu-item-adjust-clock-out">
            <LogOut className="h-4 w-4 mr-2" />
            Adjust clock-out
          </DropdownMenuItem>
        )}
        <DropdownMenuItem onSelect={() => setRecordDayDialogOpen(true)} data-testid="menu-item-record-day">
          <CalendarPlus className="h-4 w-4 mr-2" />
          Record a day
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );

  const lastOut = lastCompletedEntry?.clockOutTime
    ? [`Last out ${isSameDay(lastCompletedEntry.clockOutTime, new Date()) ? formatTime(lastCompletedEntry.clockOutTime) : `${formatDate(lastCompletedEntry.clockOutTime)} ${formatTime(lastCompletedEntry.clockOutTime)}`}`,
       lastCompletedEntry.project?.name || getLocationLabel(lastCompletedEntry.locationType)].join(" · ")
    : null;

  // D-45 redesign: phone first. The state is the page title ("Clocked out", or "Clocked in" with the time worked),
  // then the choices as large tiles and job rows, then one full-width primary button (Clock in or Clock out).
  return (
    <div className="mx-auto w-full max-w-md px-4 pt-4 md:pt-8">
      {activeShift ? (
        <ClockStatusBanner activeShift={activeShift} />
      ) : (
        <div className="mb-4 flex items-start justify-between gap-3" data-testid="hero-clocked-out">
          <div className="min-w-0">
            <h1 className="flex items-center gap-2 text-display text-ink" data-testid="text-page-title">
              <span aria-hidden className="size-2.5 shrink-0 rounded-full bg-ink-muted/50" />
              Clocked out
            </h1>
            <p className="mt-0.5 text-small text-ink-muted" data-testid="text-last-clock-out">
              {lastOut ?? "Pick where you're working, then clock in."}
            </p>
          </div>
          {timeChangeMenu}
        </div>
      )}

      <div className="space-y-4">
        {pendingRequests.length > 0 && (
          <div className="flex items-center gap-3 rounded-xl bg-warn-soft px-4 py-3" data-testid="banner-pending-request">
            <Clock className="h-5 w-5 shrink-0 text-warn" />
            <div className="min-w-0">
              <p className="text-[15px] font-semibold text-ink">
                {pendingRequests.length === 1 ? "Time change pending" : `${pendingRequests.length} time changes pending`}
              </p>
              <p className="truncate text-small text-ink-muted">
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
        {activeShift ? (
          <ClockOutCard
            onClockOut={(notes) => clockOutMutation.mutate(notes)}
            isLoading={clockOutMutation.isPending}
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
            isLoading={clockInMutation.isPending}
          />
        )}
      </div>
      {leaveOpen && <PtoDialog userId={user.id} canRequestLeave={canRequestLeave} open={leaveOpen} onOpenChange={setLeaveOpen} />}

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
