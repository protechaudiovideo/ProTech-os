import { CalendarWeekView } from "@/pages/timeclock-app/components/calendar-week-view";
import { WeekNavigation } from "@/pages/timeclock-app/components/week-navigation";
import { FloatingNav } from "@/pages/timeclock-app/components/floating-nav";
import { getWeekStart } from "@/pages/timeclock-app/lib/utils";
import { useState, useEffect } from "react";
import { useQuery } from "@tanstack/react-query";
import { queryClient } from "@/pages/timeclock-app/lib/queryClient";
import { Button } from "@/pages/timeclock-app/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/pages/timeclock-app/components/ui/card";
import { Calendar as CalendarIcon, Loader2, Settings } from "lucide-react";
import { useLocation, Link } from "wouter";
import { useToast } from "@/pages/timeclock-app/hooks/use-toast";
import type { User } from "@shared/schema/timeclock";

interface CalendarStatus {
  connected: boolean;
  email?: string;
  // ProTech OS: Google Calendar is not connected yet (Q9)
  available?: boolean;
  message?: string;
}

interface CalendarProps {
  user: User;
}

export default function Calendar({ user }: CalendarProps) {
  const [currentWeekStart, setCurrentWeekStart] = useState(getWeekStart(new Date()));
  const [, setLocation] = useLocation();
  const { toast } = useToast();

  const { data: status, isLoading: statusLoading } = useQuery<CalendarStatus>({
    queryKey: ["/api/calendar/status"],
  });


  useEffect(() => {
    const urlParams = new URLSearchParams(window.location.search);
    if (urlParams.get('connected') === 'true') {
      toast({
        title: "Connected",
        description: "Your Google Calendar has been connected successfully!",
      });
      setLocation('/calendar', { replace: true });
      queryClient.invalidateQueries({ queryKey: ["/api/calendar/status"] });
      queryClient.invalidateQueries({ queryKey: ["/api/calendar/events"] });
    }
  }, [toast, setLocation]);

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
          <h1 className="font-heading text-2xl font-semibold tracking-tight">Calendar</h1>
          <p className="text-muted-foreground text-sm mt-1">
            View your schedule and appointments
          </p>
        </div>
        <WeekNavigation
          currentDate={currentWeekStart}
          onPreviousWeek={handlePreviousWeek}
          onNextWeek={handleNextWeek}
          onToday={handleToday}
          onDateSelect={handleDateSelect}
        />
      </div>

      {statusLoading ? (
        <Card>
          <CardContent className="flex items-center justify-center py-8">
            <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
          </CardContent>
        </Card>
      ) : status?.connected ? (
        <CalendarWeekView weekStart={currentWeekStart} />
      ) : (
        <Card className="border-dashed">
          <CardHeader className="text-center pb-4">
            <div className="mx-auto h-12 w-12 rounded-full bg-muted flex items-center justify-center mb-2">
              <CalendarIcon className="h-6 w-6 text-muted-foreground" />
            </div>
            <CardTitle>Connect Your Google Calendar</CardTitle>
            <CardDescription>
              Link your personal Google Calendar to see your events and appointments here
            </CardDescription>
            {status?.message && <p className="text-sm text-muted-foreground" data-testid="text-calendar-not-connected">{status.message}</p>}
          </CardHeader>
          <CardContent className="flex justify-center pb-6">
            <Link href="/settings">
              <Button data-testid="button-go-to-settings">
                <Settings className="h-4 w-4 mr-2" />
                Go to Settings
              </Button>
            </Link>
          </CardContent>
        </Card>
      )}

      <FloatingNav activeTab="calendar" isAdmin={user.role === "admin"} canViewReports={user.role === "project_manager"} />
      
      <div className="h-20" />
    </div>
  );
}
