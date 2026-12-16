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
    <div className="flex w-full min-w-0 items-center gap-1 sm:w-auto">
      <Button 
        variant="ghost" 
        size="icon" 
        className="h-9 w-9 shrink-0 text-brand"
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
            size="sm"
            className="min-w-0 flex-1 justify-center gap-1.5 sm:min-w-[200px] [&_svg]:size-3.5"
            data-testid="button-date-picker"
          >
            <CalendarIcon />
            <span className="truncate font-medium tabular-nums">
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
        variant="ghost" 
        size="icon" 
        className="h-9 w-9 shrink-0 text-brand"
        aria-label="Next week"
        onClick={onNextWeek}
        data-testid="button-next-week"
      >
        <ChevronRight className="h-4 w-4" />
      </Button>
    </div>
  );
}
