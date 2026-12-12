import { useQuery, useMutation } from "@tanstack/react-query";
import { queryClient, apiRequest } from "@/pages/timeclock-app/lib/queryClient";
import { useToast } from "@/pages/timeclock-app/hooks/use-toast";
import { SummaryCards } from "@/pages/timeclock-app/components/summary-cards";
import { TimesheetTable } from "@/pages/timeclock-app/components/timesheet-table";
import { ManualEntryDialog } from "@/pages/timeclock-app/components/manual-entry-dialog";
import { WeekNavigation } from "@/pages/timeclock-app/components/week-navigation";
import { FloatingNav } from "@/pages/timeclock-app/components/floating-nav";
import { Skeleton } from "@/pages/timeclock-app/components/ui/skeleton";
import { getWeekStart } from "@/pages/timeclock-app/lib/utils";
import type { TimeEntryWithProject, Project, ManualEntryInput, User } from "@shared/schema/timeclock";
import { useState } from "react";

interface TimesheetProps {
  user: User;
}

export default function Timesheet({ user }: TimesheetProps) {
  const { toast } = useToast();
  const [currentWeekStart, setCurrentWeekStart] = useState(getWeekStart(new Date()));

  const { data: projects = [] } = useQuery<Project[]>({
    queryKey: ["/api/projects"],
  });

  const { data: entries = [], isLoading } = useQuery<TimeEntryWithProject[]>({
    queryKey: ["/api/time-entries", currentWeekStart.toISOString()],
  });

  const manualEntryMutation = useMutation({
    mutationFn: (data: ManualEntryInput) => apiRequest("POST", "/api/time-entries/manual", data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/time-entries"] });
      toast({ title: "Manual entry added successfully!" });
    },
    onError: (error: Error) => {
      toast({ title: "Failed to add entry", description: error.message, variant: "destructive" });
    },
  });

  const handlePreviousWeek = () => {
    const newDate = new Date(currentWeekStart);
    newDate.setDate(newDate.getDate() - 7);
    setCurrentWeekStart(newDate);
  };

  const handleNextWeek = () => {
    const newDate = new Date(currentWeekStart);
    newDate.setDate(newDate.getDate() + 7);
    setCurrentWeekStart(newDate);
  };

  const handleToday = () => {
    setCurrentWeekStart(getWeekStart(new Date()));
  };

  const handleDateSelect = (date: Date) => {
    setCurrentWeekStart(getWeekStart(date));
  };

  return (
    <div className="p-4 md:p-6 space-y-6">
      <div className="flex items-center justify-between gap-4 flex-wrap">
        <div>
          <h1 className="font-heading text-2xl font-semibold tracking-tight">Timesheet</h1>
          <p className="text-muted-foreground text-sm mt-1">
            View and manage your time entries
          </p>
        </div>
        <div className="flex items-center gap-3 flex-wrap">
          <WeekNavigation
            currentDate={currentWeekStart}
            onPreviousWeek={handlePreviousWeek}
            onNextWeek={handleNextWeek}
            onToday={handleToday}
            onDateSelect={handleDateSelect}
          />
          {user.role === "admin" && (
            <ManualEntryDialog 
              projects={projects} 
              onSubmit={(data) => manualEntryMutation.mutate(data)}
              isLoading={manualEntryMutation.isPending}
            />
          )}
        </div>
      </div>

      {isLoading ? (
        <Skeleton className="h-32" />
      ) : (
        <SummaryCards entries={entries} driveTimeAllowance={user.driveTimeAllowance ?? 45} />
      )}

      {isLoading ? (
        <Skeleton className="h-96" />
      ) : (
        <TimesheetTable entries={entries} weekStart={currentWeekStart} />
      )}

      <FloatingNav activeTab="timesheets" isAdmin={user.role === "admin"} canViewReports={user.role === "project_manager"} />
      
      <div className="h-28" />
    </div>
  );
}
