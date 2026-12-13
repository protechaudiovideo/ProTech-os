import { useState, lazy, Suspense } from "react";
import { useQuery, useMutation } from "@tanstack/react-query";
import { queryClient, apiRequest } from "@/pages/timeclock-app/lib/queryClient";
import { useToast } from "@/pages/timeclock-app/hooks/use-toast";
import { ClockInForm } from "@/pages/timeclock-app/components/clock-in-form";
import { ClockOutCard } from "@/pages/timeclock-app/components/clock-out-card";
import { ClockStatusBanner } from "@/pages/timeclock-app/components/clock-status-banner";
import { ClockOutRequestDialog } from "@/pages/timeclock-app/components/clock-out-request-dialog";
import { ManualEntryDialog } from "@/pages/timeclock-app/components/manual-entry-dialog";
import { PtoDialog } from "@/pages/timeclock-app/components/pto-card";
import { FloatingNav } from "@/pages/timeclock-app/components/floating-nav";
import { Skeleton } from "@/pages/timeclock-app/components/ui/skeleton";
import { Button } from "@/pages/timeclock-app/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/pages/timeclock-app/components/ui/dropdown-menu";
import { Clock, LogIn, LogOut, CalendarPlus } from "lucide-react";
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
      <div className="p-6 flex items-center justify-center min-h-[60dvh]">
        <Skeleton className="h-[400px] w-full max-w-md" />
      </div>
    );
  }

  return (
    <div className="p-3 md:p-6 flex flex-col items-center md:justify-center md:min-h-[60dvh]">
      {/* ProTech OS (D-41): the app's "Welcome back" greeting was removed; the shell shows who is signed in.
          UI-022: the clock-in card has the shared page title like every other page. */}
      <PageHeader
        className="mb-3 w-full max-w-md"
        title={activeShift ? "On the clock" : "Clock in"}
        // Clocked in, the title says it all; no subtitle keeps Clock out on the first phone screen.
        description={activeShift ? undefined : "Pick the job and clock in, or record a day you forgot."}
      />
      {activeShift && <ClockStatusBanner activeShift={activeShift} />}

      <div className="w-full max-w-md space-y-3">
        {pendingRequests.length > 0 && (
          <div className="bg-amber-500/10 border border-amber-500/30 rounded-lg p-3 flex items-center gap-3" data-testid="banner-pending-request">
            <Clock className="h-5 w-5 text-amber-500 shrink-0" />
            <div className="min-w-0">
              <p className="text-sm font-medium">
                {pendingRequests.length === 1 ? "Time Change Pending" : `${pendingRequests.length} Time Changes Pending`}
              </p>
              <p className="text-xs text-muted-foreground truncate">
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
              headerAction={
                <div className="flex items-center gap-2">
                <DropdownMenu modal={false}>
                  <DropdownMenuTrigger asChild>
                    <Button
                      variant="outline"
                      size="sm"
                      className="gap-1.5 text-muted-foreground"
                      data-testid="button-time-change-menu"
                    >
                      <Clock className="h-3.5 w-3.5" />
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
                      Record a Day
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
                </div>
              }
            />
        )}
      </div>
      {leaveOpen && <PtoDialog userId={user.id} canRequestLeave={canRequestLeave} open={leaveOpen} onOpenChange={setLeaveOpen} />}

      <FloatingNav activeTab="clock-in" isAdmin={user.role === "admin"} canViewReports={user.role === "project_manager"} />
      
      <div className="h-28" />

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
