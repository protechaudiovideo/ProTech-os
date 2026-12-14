import { useQuery, useMutation } from "@tanstack/react-query";
import { queryClient, apiRequest } from "@/pages/timeclock-app/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import { SummaryCards, summarizeWeek } from "@/pages/timeclock-app/components/summary-cards";
import { TimesheetTable } from "@/pages/timeclock-app/components/timesheet-table";
import { ManualEntryDialog } from "@/pages/timeclock-app/components/manual-entry-dialog";
import { WeekNavigation } from "@/pages/timeclock-app/components/week-navigation";
import { Skeleton } from "@/components/ui/skeleton";
import { getWeekStart, formatHours } from "@/pages/timeclock-app/lib/utils";
import { PageHeader } from "@/components/page-chrome";
import { useFab } from "@/components/ds";
import { Plus } from "lucide-react";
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

  const summary = summarizeWeek(entries, user.driveTimeAllowance ?? 45);
  const isAdmin = user.role === "admin";
  const [manualOpen, setManualOpen] = useState(false);
  // The "new" action (admins add an entry for anyone): the + button on phones, the header button on desktop.
  useFab(isAdmin ? { label: "Add entry", icon: Plus, onClick: () => setManualOpen(true), testId: "button-fab-manual-entry" } : null);

  // D-45 redesign: the page title with the week's headline numbers, the week switcher, the week by day (rows with
  // the hours as figures), then the week by location.
  return (
    <div className="mx-auto w-full max-w-5xl space-y-4 px-4 pt-4 md:px-6 md:pt-6">
      <PageHeader
        className="mb-0"
        title="Timesheet"
        description="Your hours, Sunday to Saturday, after breaks"
        stats={[
          { label: "Work hours", value: isLoading ? "–" : formatHours(summary.workedMinutes), testId: "headline-work-hours" },
          { label: "Overtime", value: isLoading ? "–" : formatHours(summary.overtimeMinutes), tone: summary.overtimeMinutes > 0 ? "warn" : undefined, testId: "headline-overtime" },
          { label: "Drive time", value: isLoading ? "–" : formatHours(summary.totalDriveMinutes), testId: "headline-drive-time" },
        ]}
        primaryAction={isAdmin ? { label: "Add entry", icon: Plus, onClick: () => setManualOpen(true), testId: "button-manual-entry" } : undefined}
      />
      <WeekNavigation
        currentDate={currentWeekStart}
        onPreviousWeek={handlePreviousWeek}
        onNextWeek={handleNextWeek}
        onToday={handleToday}
        onDateSelect={handleDateSelect}
      />

      {isLoading ? (
        <Skeleton className="h-96 rounded-xl" />
      ) : (
        <TimesheetTable entries={entries} weekStart={currentWeekStart} />
      )}

      {isLoading ? (
        <Skeleton className="h-32 rounded-xl" />
      ) : (
        <SummaryCards entries={entries} driveTimeAllowance={user.driveTimeAllowance ?? 45} />
      )}
      {isAdmin && (
        <ManualEntryDialog
          projects={projects}
          onSubmit={(data) => manualEntryMutation.mutate(data)}
          isLoading={manualEntryMutation.isPending}
          open={manualOpen}
          onOpenChange={setManualOpen}
        />
      )}
    </div>
  );
}
