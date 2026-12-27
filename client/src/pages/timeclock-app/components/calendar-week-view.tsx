import { useQuery } from "@tanstack/react-query";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { LayoutRow } from "@/components/ui/layout-stack";
import { Skeleton } from "@/components/ui/skeleton";
import { Calendar, Clock, MapPin, ChevronLeft, ChevronRight, CalendarDays, CalendarClock, Plus, RefreshCw } from "lucide-react";
import { format, parseISO, isSameDay, addDays, addWeeks, startOfWeek } from "date-fns";
import { useState } from "react";
import { WeekNavigation } from "@/pages/timeclock-app/components/week-navigation";
import { getPayrollDateKey } from "@shared/timeclock/payroll-period";
import type { User } from "@shared/schema/timeclock";
import type { DispatchStop } from "@shared/timeclock/dispatch";
import { PageHeader } from "@/components/page-chrome";
import { EditIcon } from "@/components/ds/edit-icon";
import { DispatchEditor, cancellationLabels } from "./dispatch-editor";
import { arrivalLabel, ReceiptNotice, StopReceipt } from "./today-stops";
import { useCrewPlan } from "../hooks/use-crew-plan";
import { Segmented } from "@/components/ds/segmented";

interface CalendarEvent {
  id: string;
  title: string;
  start: string;
  end: string;
  allDay: boolean;
  description?: string;
  location?: string;
  calendarName?: string;
}

type ViewMode = "weekly" | "daily";

// Leave is a date on the Eastern payroll calendar, not an instant in the viewer's time zone.
const easternToday = () => parseISO(getPayrollDateKey(new Date()));

export function CalendarWeekView({ user, googleConnected }: { user: User; googleConnected: boolean }) {
  const admin = user.role === "admin";
  const [editor, setEditor] = useState<{ day: string; stop?: DispatchStop }>();
  const [viewMode, setViewMode] = useState<ViewMode>("weekly");
  const [selectedDay, setSelectedDay] = useState(easternToday);
  const calendarWeekStart = startOfWeek(selectedDay, { weekStartsOn: 0 });

  const google = useQuery<CalendarEvent[]>({
    queryKey: ["/api/calendar/events", calendarWeekStart.toISOString()],
    enabled: admin && googleConnected,
    staleTime: 0,
    gcTime: 0,
  });

  const leave = useQuery<CalendarEvent[]>({
    enabled: admin,
    queryKey: ["/api/calendar/leave", format(calendarWeekStart, "yyyy-MM-dd")],
    staleTime: 0,
    gcTime: 0,
    refetchOnWindowFocus: true,
    refetchInterval: 60_000,
  });

  const from = format(calendarWeekStart, "yyyy-MM-dd");
  const to = format(addDays(calendarWeekStart, 6), "yyyy-MM-dd");
  // Only the server can grant corrections. A PM never loads leave or the shared calendar.
  const plan = useCrewPlan(user.id, { from, to });
  const team = plan.data?.canPlan === true;
  const canPlan = team && plan.isSuccess;
  const events = [...(admin ? leave.data ?? [] : []), ...(admin && googleConnected ? google.data ?? [] : [])];
  const stopsFor = (day: Date) => (plan.data?.stops ?? []).filter(stop =>
    (team || stop.workerId === user.id) && stop.date === format(day, "yyyy-MM-dd"));
  const handleDayClick = (day: Date) => {
    setSelectedDay(day);
    setViewMode("daily");
  };

  if (admin && leave.isLoading && !google.data) {
    return <Skeleton className="h-40" />;
  }

  const days = Array.from({ length: 7 }, (_, i) => addDays(calendarWeekStart, i));

  const getEventsForDay = (day: Date) => {
    return events.filter(event => {
      const eventStart = parseISO(event.start);
      return isSameDay(eventStart, day);
    });
  };

  const today = easternToday();
  const selectedStops = stopsFor(selectedDay);
  const selectedEvents = getEventsForDay(selectedDay);

  return (
    <>
    <PageHeader className="mb-2" title="Calendar" description="Crew arrivals · Eastern time" actions={<>
      <Button variant="ghost" size="sm" iconOnly="always" aria-label="Refresh crew plan" disabled={plan.offline} onClick={() => void plan.refetch()}><RefreshCw /></Button>
      {canPlan && (
        <Button size="sm" data-testid="add-stop" onClick={() => setEditor({ day: format(selectedDay < today ? today : selectedDay, "yyyy-MM-dd") })}>
          <Plus />Add stop
        </Button>
      )}
    </>} />
    {team && editor && <DispatchEditor {...editor} canSubmit={canPlan} plannerId={user.id} close={() => setEditor(undefined)} saved={stop => {
      setEditor(undefined);
      handleDayClick(parseISO(stop.date));
    }} />}
    <Card className="p-3 md:p-6" data-testid="card-calendar">
      {/* D-48 clean-up: one row with the title and a small Week / Day segmented control, one slim row to move. */}
      <div className="mb-2 flex items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-1.5">
          <Calendar className="hidden h-4 w-4 shrink-0 text-brand sm:block" />
          <h2 className="truncate text-[15px] font-semibold leading-5">{team ? "Crew plan" : "My stops"}</h2>
        </div>
        <Segmented<ViewMode>
          aria-label="Calendar view"
          value={viewMode}
          onChange={setViewMode}
          fill={false}
          size="compact"
          className="shrink-0"
          options={[
            { value: "weekly", label: <><CalendarDays aria-hidden />Week</>, testId: "button-view-weekly" },
            { value: "daily", label: <><CalendarClock aria-hidden />Day</>, testId: "button-view-daily" },
          ]}
        />
      </div>

      {plan.offline ? (
        <p role="status" className="mb-2 text-small text-warn" data-testid="crew-offline">
          {plan.data ? "Offline · Last saved plan" : "Offline · Stops unavailable"}
        </p>
      ) : (plan.denied || plan.isError || (admin && leave.isError) || (googleConnected && google.isError)) && (
        <p role="alert" className="mb-2 text-sm text-destructive" data-testid="card-calendar-error">
          {plan.denied && "You no longer have access to these stops. "}
          {plan.isError && (plan.data ? "Stops may be out of date. " : "Couldn’t load stops. ")}
          {admin && leave.isError && "Couldn’t load team leave. "}
          {googleConnected && google.isError && "Couldn’t load Google Calendar events. "}
          <Button type="button" variant="link" size="inline" onClick={() => {
            if (admin && leave.isError) void leave.refetch();
            if (plan.isError || plan.denied) void plan.refetch();
            if (googleConnected && google.isError) void google.refetch();
          }}>Try again</Button>
        </p>
      )}
      <div className="mb-3 flex items-center justify-between gap-2">
        {viewMode === "weekly" ? (
          <WeekNavigation
            currentDate={selectedDay}
            onPreviousWeek={() => setSelectedDay(addWeeks(selectedDay, -1))}
            onNextWeek={() => setSelectedDay(addWeeks(selectedDay, 1))}
            onToday={() => setSelectedDay(today)}
            onDateSelect={setSelectedDay}
          />
        ) : (
          <>
            <div className="flex items-center gap-0.5">
              <Button variant="ghost" size="icon" aria-label="Previous day" onClick={() => setSelectedDay(addDays(selectedDay, -1))} data-testid="button-calendar-prev">
                <ChevronLeft />
              </Button>
              <Button variant="ghost" size="icon" aria-label="Next day" onClick={() => setSelectedDay(addDays(selectedDay, 1))} data-testid="button-calendar-next">
                <ChevronRight />
              </Button>
              <Button variant="ghost" size="sm" onClick={() => setSelectedDay(today)} data-testid="button-calendar-today">
                Today
              </Button>
            </div>
            <div className="text-[13px] font-medium text-right text-ink-muted tabular-nums" data-testid="text-calendar-range">
              <span className="hidden sm:inline">{format(selectedDay, 'EEEE, MMMM d, yyyy')}</span>
              <span className="sm:hidden">{format(selectedDay, 'EEE, MMM d')}</span>
            </div>
          </>
        )}
      </div>

      {plan.isLoading && <p role="status" className="mb-2 text-small text-ink-muted">Loading stops…</p>}
      {googleConnected && google.isLoading && (
        <p role="status" className="mb-2 text-sm text-muted-foreground">Loading Google Calendar…</p>
      )}

      {viewMode === "weekly" ? (
        <>
          <div className="hidden md:grid grid-cols-7 gap-2">
            {days.map((day) => {
              const dayEvents = getEventsForDay(day);
              const stops = stopsFor(day);
              const isToday = isSameDay(day, today);
              const isSelected = isSameDay(day, selectedDay);

              return (
                <div key={day.toISOString()}
                  className={`grid min-h-24 min-w-0 rounded-md border transition-colors hover-elevate ${
                    isToday ? 'bg-primary/5 border-primary/20' : 
                    isSelected ? 'bg-accent/50 border-accent' : 
                    'bg-muted/30 border-transparent'
                  }`}>
                  <Button surface="line" className="flex flex-col items-start"
                    onClick={() => handleDayClick(day)}
                    data-testid={`calendar-day-${format(day, 'yyyy-MM-dd')}`}
                  >
                    <div className="w-full p-2">
                      <div className="text-xs font-medium text-muted-foreground mb-1">
                        {format(day, 'EEE')}
                      </div>
                      <div className={`text-sm font-semibold mb-2 ${isToday ? 'text-primary' : ''}`}>
                        {format(day, 'd')}
                      </div>

                      <div className="w-full space-y-1">
                        <StopSummary stops={stops} team={team} />
                        {dayEvents.slice(0, 3).map((event) => (
                          <div
                            key={event.id}
                            className={event.id.startsWith("leave-") ? "text-xs p-1 rounded bg-brand-soft text-brand [overflow-wrap:anywhere]" : "text-xs p-1 rounded bg-accent/50 truncate"}
                            title={event.title}
                            data-testid={`calendar-event-${event.id}`}
                          >
                            <span className="font-medium">{event.title}</span>
                          </div>
                        ))}
                        {dayEvents.length > 3 && (
                          <div className="text-xs text-muted-foreground">
                            +{dayEvents.length - 3} more
                          </div>
                        )}
                      </div>
                    </div>
                  </Button>
                </div>
              );
            })}
          </div>

          <div className="md:hidden -mx-3 -mb-3 overflow-hidden border-t border-line">
            {days.map((day) => {
              const dayEvents = getEventsForDay(day);
              const stops = stopsFor(day);
              const isToday = isSameDay(day, today);

              return (
                <div key={day.toISOString()}
                  className={`overflow-hidden border-b border-line transition-colors last:border-b-0 hover:bg-surface-sunk ${
                    isToday ? 'bg-brand-soft/60' : ''
                  }`}>
                  <Button surface="detail-row" className="gap-3"
                    onClick={() => handleDayClick(day)}
                    data-testid={`calendar-day-mobile-${format(day, 'yyyy-MM-dd')}`}
                  >
                    <div className={`w-9 flex-shrink-0 text-center ${isToday ? 'text-brand' : 'text-ink'}`}>
                      <div className="text-[11px] font-medium leading-4 text-ink-muted">
                        {format(day, 'EEE')}
                      </div>
                      <div className="text-[17px] font-semibold leading-[22px]">
                        {format(day, 'd')}
                      </div>
                    </div>
                    <div className="min-w-0 flex-1 overflow-hidden">
                      <StopSummary stops={stops} team={team} />
                      {dayEvents.length > 0 ? (
                        <div className="space-y-0.5">
                          {dayEvents.slice(0, 2).map((event) => (
                            <div key={event.id} className="truncate text-[14px] leading-5">
                              {!event.allDay && (
                                <span className="mr-1 text-[12px] tabular-nums text-ink-muted">
                                  {format(parseISO(event.start), 'h:mma')}
                                </span>
                              )}
                              <span className="font-medium text-ink">{event.title}</span>
                            </div>
                          ))}
                          {dayEvents.length > 2 && (
                            <div className="text-[12px] text-ink-muted">
                              +{dayEvents.length - 2} more
                            </div>
                          )}
                        </div>
                      ) : !stops.length && (
                        <span className="text-[13px] text-ink-muted">{plan.isLoading ? "" : (plan.isError || plan.denied) ? "Stops unavailable" : team ? "No events" : "No stops"}</span>
                      )}
                    </div>
                    <ChevronRight className="h-3.5 w-3.5 flex-shrink-0 text-ink-muted" />
                  </Button>
                </div>
              );
            })}
          </div>
        </>
      ) : (
        <>
          <ReceiptNotice plan={plan} />
          <div className="divide-y divide-line">
            {selectedStops.map(stop => (
              <div key={stop.id} className="flex items-center gap-2 py-2" data-testid="daily-stop">
                <div className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                  <LayoutRow wrap={false}>
                    <div className="min-w-0 flex-1">
                      <p className="text-row font-semibold">{team && stop.workerName + " · "}{stop.projectName}</p>
                      <div className="flex flex-wrap items-center gap-x-2 text-small">
                        <span>
                          {stop.status === "cancelled" ? <span className="text-warn">Cancelled · </span> : "Arrive by "}
                          <span className="tabular-nums">{arrivalLabel(stop.arrival)} ET</span>
                          {stop.status === "cancelled" && stop.cancellationReason && " · " + cancellationLabels[stop.cancellationReason]}
                          {stop.status === "scheduled" && stop.end && " · Finish " + arrivalLabel(stop.end) + " ET"}
                          {stop.status === "scheduled" && stop.travelMinutes != null && " · " + stop.travelMinutes + " min travel"}
                        </span>
                        {!stop.canAcknowledge && <StopReceipt stop={stop} plan={plan} team={team} />}
                      </div>
                    </div>
                    {stop.canAcknowledge && stop.workerId === user.id && <StopReceipt stop={stop} plan={plan} />}
                  </LayoutRow>
                  <p className="text-small text-ink-muted">
                    {stop.revision > 1 && "Updated · "}
                    {{ben: "Ben", mike: "Mike", admin: "Admin", project_manager: "Project manager"}[stop.changedBy]}
                    {" · " + {sms: "Text", slack: "Slack", call: "Call", email: "Email", manual: "Timeclock"}[stop.source]}
                    {" · " + new Date(stop.issuedAt).toLocaleString("en-US", {
                      month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: "America/New_York",
                    }) + " ET"}
                  </p>
                </div>
                {canPlan && stop.date >= getPayrollDateKey(new Date()) && (
                  <Button variant="ghost" size="sm" iconOnly="always" aria-label={`Edit stop for ${stop.workerName} at ${stop.projectName}`}
                    onClick={() => setEditor({day: stop.date, stop})} data-testid="edit-stop"><EditIcon /></Button>
                )}
              </div>
            ))}
          </div>
          {selectedEvents.length > 0 && selectedStops.length > 0 && (
            <h3 className="py-2 text-small font-semibold text-ink-muted">Calendar events and leave</h3>
          )}
          {(selectedEvents.length > 0 || (!selectedStops.length && plan.isSuccess && !(admin && leave.isError) && !(googleConnected && google.isError))) && (
            <DailyView events={selectedEvents} />
          )}
        </>
      )}
    </Card>
    </>
  );
}

function StopSummary({stops, team}: {stops: DispatchStop[]; team: boolean}) {
  if (!stops.length) return null;
  // Keep crew plans separate from leave and synced events. Open the day for the source and latest change.
  return (
    <div className="text-small text-brand-ink md:space-y-1">
      {stops.slice(0, 2).map(stop => (
        <div key={stop.id} className="truncate" data-testid="planned-stop">
          <span className={stop.status === "cancelled" ? "text-warn" : "font-medium tabular-nums"}>
            {stop.status === "cancelled" && <span className="md:max-xl:block">Cancelled </span>}
            {arrivalLabel(stop.arrival)}
          </span>
          {team && <span className="md:block md:truncate"> {stop.workerName}</span>}
          <span className="md:block md:truncate md:text-ink">{team && <span className="md:hidden"> · </span>} {stop.projectName}</span>
        </div>
      ))}
      {stops.length > 2 && <span>+{stops.length - 2} more {stops.length === 3 ? "stop" : "stops"}</span>}
    </div>
  );
}

function DailyView({ events }: { events: CalendarEvent[] }) {
  return (
    <div className="overflow-hidden rounded-lg border border-line" data-testid="calendar-daily-view">
      {events.length === 0 ? (
        <div className="py-6 text-center text-[13px] text-ink-muted">
          <Calendar className="mx-auto mb-1.5 h-5 w-5 opacity-50" />
          <p>No events scheduled for this day</p>
        </div>
      ) : (
        events.map((event) => (
          <div 
            key={event.id}
            className="overflow-hidden border-b border-line px-3 py-2.5 last:border-b-0"
            data-testid={`daily-event-${event.id}`}
          >
            <h4 className="text-[14px] font-semibold leading-5 [overflow-wrap:anywhere]">{event.title}</h4>
            {event.calendarName && (
              <span className="text-xs text-muted-foreground">{event.calendarName}</span>
            )}
            <div className="mt-0.5 flex flex-col gap-0.5 text-[12px] leading-4 text-ink-muted sm:flex-row sm:items-center sm:gap-4">
              {!event.allDay ? (
                <span className="flex items-center gap-1 flex-shrink-0">
                  <Clock className="h-3 w-3 flex-shrink-0" />
                  {format(parseISO(event.start), 'h:mm a')} - {format(parseISO(event.end), 'h:mm a')}
                </span>
              ) : (
                <span className="flex items-center gap-1 flex-shrink-0">
                  <Clock className="h-3 w-3 flex-shrink-0" />
                  All day
                </span>
              )}
              {event.location && (
                <a 
                  href={`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(event.location)}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex items-center gap-1 min-w-0 text-primary hover:underline"
                  onClick={(e) => e.stopPropagation()}
                  data-testid={`link-location-${event.id}`}
                >
                  <MapPin className="h-3 w-3 flex-shrink-0" />
                  <span className="truncate">{event.location}</span>
                </a>
              )}
            </div>
            {event.description && (
              <p className="mt-1 text-[12px] leading-4 text-ink-muted line-clamp-2">
                {event.description}
              </p>
            )}
          </div>
        ))
      )}
    </div>
  );
}
