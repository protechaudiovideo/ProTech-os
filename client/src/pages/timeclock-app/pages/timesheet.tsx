import { useQuery, useMutation } from "@tanstack/react-query";
import { queryClient, apiRequest } from "@/pages/timeclock-app/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import { SummaryCards } from "@/pages/timeclock-app/components/summary-cards";
import { TimesheetTable } from "@/pages/timeclock-app/components/timesheet-table";
import { ManualEntryDialog } from "@/pages/timeclock-app/components/manual-entry-dialog";
import { WeekNavigation } from "@/pages/timeclock-app/components/week-navigation";
import { FloatingNav } from "@/pages/timeclock-app/components/floating-nav";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { PageHeader } from "@/components/page-chrome";
import { usePto } from "@/pages/timeclock-app/hooks/use-pto";
import { getWeekEnd, getWeekStart } from "@/pages/timeclock-app/lib/utils";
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

  // Match the date labels on this timesheet. A Sunday–Saturday week can span two allowances.
  const firstYear = currentWeekStart.getFullYear();
  const lastYear = getWeekEnd(currentWeekStart).getFullYear();
  const first = usePto(firstYear);
  const last = usePto(lastYear, firstYear !== lastYear);
  const leave = [...(first.data?.requests ?? []), ...(firstYear !== lastYear ? last.data?.requests ?? [] : [])]
    .filter(row => row.userId === user.id && row.status === "approved");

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
    <div className="px-4 pt-3 md:p-6 space-y-3 md:space-y-4">
      {/* D-48 clean-up: the shared page title, the week as one slim row, then the week's numbers and entries. */}
      <PageHeader
        className="mb-0"
        title="Timesheet"
        description="View and manage your time entries"
        actions={user.role === "admin" ? (
          <ManualEntryDialog
            userRole={user.role}
            projects={projects}
            onSubmit={(data) => manualEntryMutation.mutate(data)}
            isLoading={manualEntryMutation.isPending}
          />
        ) : undefined}
      />
      <WeekNavigation
        currentDate={currentWeekStart}
        onPreviousWeek={handlePreviousWeek}
        onNextWeek={handleNextWeek}
        onToday={handleToday}
        onDateSelect={handleDateSelect}
      />

      {isLoading ? (
        <Skeleton className="h-32" />
      ) : (
        <SummaryCards entries={entries} driveTimeAllowance={user.driveTimeAllowance ?? 45} />
      )}

      {(first.isError || (firstYear !== lastYear && last.isError)) && (
        <p role="alert" className="text-sm text-warn">Paid leave couldn’t load. <Button type="button" variant="link" size="inline" onClick={() => {
          if (first.isError) first.refetch();
          if (lastYear !== firstYear && last.isError) last.refetch();
        }}>Try again</Button></p>
      )}

      {isLoading ? (
        <Skeleton className="h-96" />
      ) : (
        <TimesheetTable leave={leave} entries={entries} weekStart={currentWeekStart} />
      )}

      <FloatingNav activeTab="timesheets" isAdmin={user.role === "admin"} canViewReports={user.role === "project_manager"} />
      
      <div className="h-20" />
    </div>
  );
}
