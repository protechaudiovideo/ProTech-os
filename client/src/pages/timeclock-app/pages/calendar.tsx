import { CalendarWeekView } from "@/pages/timeclock-app/components/calendar-week-view";
import { PageHeader } from "@/components/page-chrome";
import { useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Card, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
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
      <PageHeader className="mb-0" title="Calendar" description="Shared company schedule" />
      {isAdmin ? (
        <>
          <CalendarWeekView googleConnected={!!status?.connected && !!status.canView} />
          {isError ? (
            <div className="flex items-center gap-2 text-sm text-muted-foreground">
              <p role="alert">Couldn’t check Google Calendar access.</p>
              <Button size="sm" variant="outline" onClick={() => void refetch()}>Try again</Button>
            </div>
          ) : !isLoading && !status?.connected && (
            <p className="text-sm text-muted-foreground" data-testid="text-calendar-not-connected">
              Google Calendar is disconnected. Team leave still appears here.{" "}
              {status?.canConfigure && status.managedIn && (
                <Button asChild variant="link" size="inline" className="inline">
                  <Link href={`~${status.managedIn}`} data-testid="button-go-to-settings">Calendar settings</Link>
                </Button>
              )}
            </p>
          )}
        </>
      ) : (
        <Card className="border-dashed">
          <CardHeader className="text-center pb-4">
            <CardTitle>Company calendar</CardTitle>
            <CardDescription data-testid="text-calendar-admins-only">
              Only Time Clock admins can view the shared company calendars.
            </CardDescription>
          </CardHeader>
        </Card>
      )}
    </div>
  );
}
