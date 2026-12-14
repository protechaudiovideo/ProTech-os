import { useState } from "react";
import { ChevronLeft, ChevronRight, Calendar as CalendarIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Calendar } from "@/components/ui/calendar";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { formatDate, getWeekStart, getWeekEnd } from "@/pages/timeclock-app/lib/utils";

interface WeekNavigationProps {
  currentDate: Date;
  onPreviousWeek: () => void;
  onNextWeek: () => void;
  onToday: () => void;
  onDateSelect?: (date: Date) => void;
}

export function WeekNavigation({ currentDate, onPreviousWeek, onNextWeek, onToday, onDateSelect }: WeekNavigationProps) {
  const [calendarOpen, setCalendarOpen] = useState(false);
  const weekStart = getWeekStart(currentDate);
  const weekEnd = getWeekEnd(currentDate);
  const isCurrentWeek = new Date() >= weekStart && new Date() <= weekEnd;

  const handleDateSelect = (date: Date | undefined) => {
    if (date) {
      if (onDateSelect) {
        onDateSelect(date);
      } else {
        onToday();
      }
      setCalendarOpen(false);
    }
  };

  return (
    <div className="flex w-full min-w-0 items-center gap-2 md:w-auto">
      <Button 
        variant="outline" 
        size="icon" 
        className="size-11 shrink-0"
        aria-label="Previous week"
        onClick={onPreviousWeek}
        data-testid="button-prev-week"
      >
        <ChevronLeft className="h-4 w-4" />
      </Button>
      
      <Popover open={calendarOpen} onOpenChange={setCalendarOpen}>
        <PopoverTrigger asChild>
          <Button 
            variant="outline" 
            className="min-h-11 min-w-0 flex-1 justify-center gap-2 md:min-w-[220px] md:flex-none"
            data-testid="button-date-picker"
          >
            <CalendarIcon className="h-4 w-4" />
            <span className="truncate font-medium">
              {formatDate(weekStart)} — {formatDate(weekEnd)}
            </span>
          </Button>
        </PopoverTrigger>
        <PopoverContent className="w-auto p-0" align="center">
          <Calendar
            mode="single"
            selected={currentDate}
            onSelect={handleDateSelect}
            initialFocus
          />
          {!isCurrentWeek && (
            <div className="p-2 border-t">
              <Button 
                variant="ghost" 
                size="sm" 
                onClick={() => {
                  onToday();
                  setCalendarOpen(false);
                }}
                className="w-full"
                data-testid="button-go-to-today"
              >
                Go to Today
              </Button>
            </div>
          )}
        </PopoverContent>
      </Popover>
      
      <Button 
        variant="outline" 
        size="icon" 
        className="size-11 shrink-0"
        aria-label="Next week"
        onClick={onNextWeek}
        data-testid="button-next-week"
      >
        <ChevronRight className="h-4 w-4" />
      </Button>
    </div>
  );
}
