import { useQuery } from "@tanstack/react-query";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Calendar, Clock, MapPin, ChevronLeft, ChevronRight, CalendarDays, CalendarClock } from "lucide-react";
import { format, parseISO, isSameDay, addDays, addWeeks, startOfDay, startOfWeek } from "date-fns";
import { useState, useEffect } from "react";
import { Segment, Segmented } from "@/pages/timeclock-app/components/segmented";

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

interface CalendarWeekViewProps {
  weekStart: Date;
}

export function CalendarWeekView({ weekStart }: CalendarWeekViewProps) {
  const [viewMode, setViewMode] = useState<ViewMode>("weekly");
  const [currentDate, setCurrentDate] = useState(weekStart);
  const [selectedDay, setSelectedDay] = useState(new Date());

  // Sync with parent's weekStart prop when it changes
  useEffect(() => {
    setCurrentDate(weekStart);
  }, [weekStart]);

  const calendarWeekStart = startOfWeek(currentDate, { weekStartsOn: 0 });

  const { data: status } = useQuery<{ connected: boolean; canView: boolean }>({
    queryKey: ["/api/calendar/status"],
  });

  const { data: events = [], isLoading, error } = useQuery<CalendarEvent[]>({
    queryKey: ["/api/calendar/events", calendarWeekStart.toISOString()],
    enabled: status?.connected === true && status.canView,
    staleTime: 0,
    gcTime: 0,
  });

  const handlePreviousWeek = () => {
    setCurrentDate(addWeeks(currentDate, -1));
  };

  const handleNextWeek = () => {
    setCurrentDate(addWeeks(currentDate, 1));
  };

  const handlePreviousDay = () => {
    const newDay = addDays(selectedDay, -1);
    setSelectedDay(newDay);
    if (newDay < calendarWeekStart) {
      setCurrentDate(addWeeks(currentDate, -1));
    }
  };

  const handleNextDay = () => {
    const newDay = addDays(selectedDay, 1);
    setSelectedDay(newDay);
    const weekEnd = addDays(calendarWeekStart, 6);
    if (newDay > weekEnd) {
      setCurrentDate(addWeeks(currentDate, 1));
    }
  };

  const handleToday = () => {
    const today = new Date();
    setCurrentDate(today);
    setSelectedDay(today);
  };

  const handleDayClick = (day: Date) => {
    setSelectedDay(day);
    setViewMode("daily");
  };

  if (!status?.connected || isLoading) {
    return (
      <Card className="p-4 md:p-6">
        <div className="flex items-center gap-2 mb-4">
          <Calendar className="h-4 w-4 text-muted-foreground" />
          <h2 className="text-lg font-semibold">Google Calendar</h2>
        </div>
        <Skeleton className="h-40" />
      </Card>
    );
  }

  if (error) {
    return (
      <Card className="p-4 md:p-6" data-testid="card-calendar-error">
        <div className="flex items-center gap-2 mb-4">
          <Calendar className="h-4 w-4 text-muted-foreground" />
          <h2 className="text-lg font-semibold">Google Calendar</h2>
        </div>
        <p className="text-muted-foreground text-sm">
          Failed to load calendar events.
        </p>
      </Card>
    );
  }

  const days = Array.from({ length: 7 }, (_, i) => addDays(calendarWeekStart, i));

  const getEventsForDay = (day: Date) => {
    return events.filter(event => {
      const eventStart = parseISO(event.start);
      return isSameDay(startOfDay(eventStart), startOfDay(day));
    });
  };

  const weekEndDate = addDays(calendarWeekStart, 6);

  return (
    <Card className="p-3 md:p-6" data-testid="card-calendar">
      {/* D-48 clean-up: one row with the title and a small Week / Day segmented control, one slim row to move. */}
      <div className="mb-2 flex items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-1.5">
          <Calendar className="h-4 w-4 shrink-0 text-brand" />
          <h2 className="truncate text-[15px] font-semibold leading-5">Google Calendar</h2>
        </div>
        <Segmented label="Calendar view" className="shrink-0">
          <Segment active={viewMode === "weekly"} onClick={() => setViewMode("weekly")} data-testid="button-view-weekly">
            <CalendarDays />
            Week
          </Segment>
          <Segment active={viewMode === "daily"} onClick={() => setViewMode("daily")} data-testid="button-view-daily">
            <CalendarClock />
            Day
          </Segment>
        </Segmented>
      </div>

      <div className="mb-3 flex items-center justify-between gap-2">
        <div className="flex items-center gap-0.5">
          <Button 
            variant="ghost" 
            size="icon"
            className="h-8 w-8 text-brand"
            aria-label={viewMode === "weekly" ? "Previous week" : "Previous day"}
            onClick={viewMode === "weekly" ? handlePreviousWeek : handlePreviousDay}
            data-testid="button-calendar-prev"
          >
            <ChevronLeft className="h-4 w-4" />
          </Button>
          <Button 
            variant="ghost" 
            size="icon"
            className="h-8 w-8 text-brand"
            aria-label={viewMode === "weekly" ? "Next week" : "Next day"}
            onClick={viewMode === "weekly" ? handleNextWeek : handleNextDay}
            data-testid="button-calendar-next"
          >
            <ChevronRight className="h-4 w-4" />
          </Button>
          <Button 
            variant="ghost" 
            size="sm"
            className="px-2 text-brand"
            onClick={handleToday}
            data-testid="button-calendar-today"
          >
            Today
          </Button>
        </div>
        
        <div className="text-[13px] font-medium text-right text-ink-muted tabular-nums" data-testid="text-calendar-range">
          {viewMode === "weekly" ? (
            <>
              {format(calendarWeekStart, 'MMM d')} — {format(weekEndDate, 'MMM d, yyyy')}
            </>
          ) : (
            <>
              <span className="hidden sm:inline">{format(selectedDay, 'EEEE, MMMM d, yyyy')}</span>
              <span className="sm:hidden">{format(selectedDay, 'EEE, MMM d')}</span>
            </>
          )}
        </div>
      </div>

      {viewMode === "weekly" ? (
        <>
          <div className="hidden md:grid grid-cols-7 gap-2">
            {days.map((day) => {
              const dayEvents = getEventsForDay(day);
              const isToday = isSameDay(day, new Date());
              const isSelected = isSameDay(day, selectedDay);
              
              return (
                <div 
                  key={day.toISOString()} 
                  className={`min-h-24 p-2 rounded-md border cursor-pointer transition-colors hover-elevate ${
                    isToday ? 'bg-primary/5 border-primary/20' : 
                    isSelected ? 'bg-accent/50 border-accent' : 
                    'bg-muted/30 border-transparent'
                  }`}
                  onClick={() => handleDayClick(day)}
                  data-testid={`calendar-day-${format(day, 'yyyy-MM-dd')}`}
                >
                  <div className="text-xs font-medium text-muted-foreground mb-1">
                    {format(day, 'EEE')}
                  </div>
                  <div className={`text-sm font-semibold mb-2 ${isToday ? 'text-primary' : ''}`}>
                    {format(day, 'd')}
                  </div>
                  
                  <div className="space-y-1">
                    {dayEvents.slice(0, 3).map((event) => (
                      <div 
                        key={event.id}
                        className="text-xs p-1 rounded bg-accent/50 truncate"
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
              );
            })}
          </div>

          <div className="md:hidden -mx-3 -mb-3 overflow-hidden border-t border-line">
            {days.map((day) => {
              const dayEvents = getEventsForDay(day);
              const isToday = isSameDay(day, new Date());
              
              return (
                <div 
                  key={day.toISOString()} 
                  className={`flex cursor-pointer items-center gap-3 overflow-hidden border-b border-line px-3 py-2 transition-colors last:border-b-0 hover:bg-surface-sunk ${
                    isToday ? 'bg-brand-soft/60' : ''
                  }`}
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
                    ) : (
                      <span className="text-[13px] text-ink-muted">No events</span>
                    )}
                  </div>
                  <ChevronRight className="h-3.5 w-3.5 flex-shrink-0 text-ink-muted" />
                </div>
              );
            })}
          </div>
        </>
      ) : (
        <DailyView day={selectedDay} events={getEventsForDay(selectedDay)} />
      )}
    </Card>
  );
}

function DailyView({ day, events }: { day: Date; events: CalendarEvent[] }) {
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
