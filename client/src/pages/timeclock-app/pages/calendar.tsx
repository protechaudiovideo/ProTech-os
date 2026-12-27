import { CalendarWeekView } from "@/pages/timeclock-app/components/calendar-week-view";
import { useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Link } from "wouter";
import type { User } from "@shared/schema/timeclock";

interface CalendarStatus {
  connected: boolean;
  canView?: boolean;
  canConfigure?: boolean;
  managedIn?: string;
}

export default function Calendar({ user }: { user: User }) {
  const isAdmin = user.role === "admin";
  const { data: status, isLoading, isError, refetch } = useQuery<CalendarStatus>({
    queryKey: ["/api/calendar/status"],
    enabled: isAdmin,
    staleTime: 0,
  });

  return (
    <div className="px-4 pt-3 md:p-6 space-y-3 md:space-y-4">
      <CalendarWeekView user={user} googleConnected={isAdmin && !!status?.connected && !!status.canView} />
      {isAdmin && (
        <>
          {isError ? (
            <div className="flex items-center gap-2 text-sm text-muted-foreground">
              <p role="alert">Couldn’t check Google Calendar access.</p>
              <Button size="sm" variant="outline" onClick={() => void refetch()}>Try again</Button>
            </div>
          ) : !isLoading && !status?.connected && (
            <p className="text-sm text-muted-foreground" data-testid="text-calendar-not-connected">
              Google Calendar is disconnected. Crew stops and leave still appear here.{" "}
              {status?.canConfigure && status.managedIn && (
                <Button asChild variant="link" size="inline" className="inline">
                  <Link href={`~${status.managedIn}`} data-testid="button-go-to-settings">Calendar settings</Link>
                </Button>
              )}
            </p>
          )}
        </>
      )}
    </div>
  );
}
