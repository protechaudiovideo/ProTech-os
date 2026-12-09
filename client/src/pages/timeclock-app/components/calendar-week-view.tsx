import { useQuery } from "@tanstack/react-query";
import { Card } from "@/pages/timeclock-app/components/ui/card";
import { Button } from "@/pages/timeclock-app/components/ui/button";
import { Skeleton } from "@/pages/timeclock-app/components/ui/skeleton";
import { Calendar, Clock, MapPin, ChevronLeft, ChevronRight, CalendarDays, CalendarClock } from "lucide-react";
import { format, parseISO, isSameDay, addDays, addWeeks, startOfDay, startOfWeek } from "date-fns";
import { useState, useEffect } from "react";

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

  const { data: status } = useQuery<{ connected: boolean }>({
    queryKey: ["/api/calendar/status"],
  });

  const { data: events = [], isLoading, error } = useQuery<CalendarEvent[]>({
    queryKey: ["/api/calendar/events", calendarWeekStart.toISOString()],
    enabled: status?.connected === true,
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
          <Calendar className="h-5 w-5 text-muted-foreground" />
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
          <Calendar className="h-5 w-5 text-muted-foreground" />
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
    <Card className="p-4 md:p-6" data-testid="card-calendar">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-4">
        <div className="flex items-center gap-2">
          <Calendar className="h-5 w-5 text-primary" />
          <h2 className="text-lg font-semibold">Google Calendar</h2>
        </div>
        
        <div className="flex items-center border rounded-md">
          <Button 
            variant={viewMode === "weekly" ? "secondary" : "ghost"} 
            size="sm"
            onClick={() => setViewMode("weekly")}
            className="rounded-r-none"
            data-testid="button-view-weekly"
          >
            <CalendarDays className="h-4 w-4 sm:mr-1" />
            <span className="hidden sm:inline">Week</span>
          </Button>
          <Button 
            variant={viewMode === "daily" ? "secondary" : "ghost"} 
            size="sm"
            onClick={() => setViewMode("daily")}
            className="rounded-l-none"
            data-testid="button-view-daily"
          >
            <CalendarClock className="h-4 w-4 sm:mr-1" />
            <span className="hidden sm:inline">Day</span>
          </Button>
        </div>
      </div>

      <div className="flex items-center justify-between gap-2 mb-4">
        <div className="flex items-center gap-1 sm:gap-2">
          <Button 
            variant="outline" 
            size="icon"
            onClick={viewMode === "weekly" ? handlePreviousWeek : handlePreviousDay}
            data-testid="button-calendar-prev"
          >
            <ChevronLeft className="h-4 w-4" />
          </Button>
          <Button 
            variant="outline" 
            size="icon"
            onClick={viewMode === "weekly" ? handleNextWeek : handleNextDay}
            data-testid="button-calendar-next"
          >
            <ChevronRight className="h-4 w-4" />
          </Button>
          <Button 
            variant="ghost" 
            size="sm"
            onClick={handleToday}
            data-testid="button-calendar-today"
          >
            Today
          </Button>
        </div>
        
        <div className="text-xs sm:text-sm font-medium text-right" data-testid="text-calendar-range">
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

          <div className="md:hidden space-y-2 overflow-hidden">
            {days.map((day) => {
              const dayEvents = getEventsForDay(day);
              const isToday = isSameDay(day, new Date());
              
              return (
                <div 
                  key={day.toISOString()} 
                  className={`p-3 rounded-md border cursor-pointer transition-colors hover-elevate overflow-hidden ${
                    isToday ? 'bg-primary/5 border-primary/20' : 'bg-muted/30 border-transparent'
                  }`}
                  onClick={() => handleDayClick(day)}
                  data-testid={`calendar-day-mobile-${format(day, 'yyyy-MM-dd')}`}
                >
                  <div className="flex items-center gap-3">
                    <div className={`text-center flex-shrink-0 w-12 ${isToday ? 'text-primary' : ''}`}>
                      <div className="text-xs font-medium text-muted-foreground">
                        {format(day, 'EEE')}
                      </div>
                      <div className="text-xl font-bold">
                        {format(day, 'd')}
                      </div>
                    </div>
                    <div className="flex-1 min-w-0 overflow-hidden">
                      {dayEvents.length > 0 ? (
                        <div className="space-y-1">
                          {dayEvents.slice(0, 2).map((event) => (
                            <div key={event.id} className="text-sm truncate">
                              {!event.allDay && (
                                <span className="text-muted-foreground text-xs mr-1">
                                  {format(parseISO(event.start), 'h:mma')}
                                </span>
                              )}
                              <span className="font-medium">{event.title}</span>
                            </div>
                          ))}
                          {dayEvents.length > 2 && (
                            <div className="text-xs text-muted-foreground">
                              +{dayEvents.length - 2} more
                            </div>
                          )}
                        </div>
                      ) : (
                        <span className="text-sm text-muted-foreground">No events</span>
                      )}
                    </div>
                    <ChevronRight className="h-4 w-4 text-muted-foreground flex-shrink-0" />
                  </div>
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
    <div className="space-y-3 overflow-hidden" data-testid="calendar-daily-view">
      {events.length === 0 ? (
        <div className="text-center py-8 text-muted-foreground">
          <Calendar className="h-12 w-12 mx-auto mb-2 opacity-50" />
          <p>No events scheduled for this day</p>
        </div>
      ) : (
        events.map((event) => (
          <div 
            key={event.id}
            className="p-4 rounded-lg border bg-muted/30 overflow-hidden"
            data-testid={`daily-event-${event.id}`}
          >
            <h4 className="font-semibold truncate">{event.title}</h4>
            {event.calendarName && (
              <span className="text-xs text-muted-foreground">{event.calendarName}</span>
            )}
            <div className="flex flex-col sm:flex-row sm:items-center gap-2 sm:gap-4 mt-2 text-sm text-muted-foreground">
              {!event.allDay ? (
                <span className="flex items-center gap-1 flex-shrink-0">
                  <Clock className="h-4 w-4 flex-shrink-0" />
                  {format(parseISO(event.start), 'h:mm a')} - {format(parseISO(event.end), 'h:mm a')}
                </span>
              ) : (
                <span className="flex items-center gap-1 flex-shrink-0">
                  <Clock className="h-4 w-4 flex-shrink-0" />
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
                  <MapPin className="h-4 w-4 flex-shrink-0" />
                  <span className="truncate">{event.location}</span>
                </a>
              )}
            </div>
            {event.description && (
              <p className="mt-2 text-sm text-muted-foreground line-clamp-2">
                {event.description}
              </p>
            )}
          </div>
        ))
      )}
    </div>
  );
}
