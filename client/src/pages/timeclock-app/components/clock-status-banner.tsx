import { Clock, MapPin, Coffee } from "lucide-react";
import { Card } from "@/pages/timeclock-app/components/ui/card";
import { LocationBadge } from "@/pages/timeclock-app/components/location-badge";
import { formatTime, formatDuration, calculateDuration } from "@/pages/timeclock-app/lib/utils";
import type { TimeEntryWithProject } from "@shared/schema/timeclock";
import { useEffect, useState } from "react";

interface ClockStatusBannerProps {
  activeShift: TimeEntryWithProject;
}

export function ClockStatusBanner({ activeShift }: ClockStatusBannerProps) {
  const [elapsed, setElapsed] = useState(0);
  const [breakElapsed, setBreakElapsed] = useState(0);
  
  const isOnBreak = !!activeShift.breakStartTime;
  const address = activeShift.address || activeShift.project?.address;
  const projectName = activeShift.project?.name;

  useEffect(() => {
    const updateElapsed = () => {
      const totalElapsed = calculateDuration(activeShift.clockInTime, new Date());
      const previousBreakMinutes = activeShift.breakMinutes || 0;
      
      let currentBreakMinutes = 0;
      if (activeShift.breakStartTime) {
        currentBreakMinutes = calculateDuration(activeShift.breakStartTime, new Date());
        setBreakElapsed(currentBreakMinutes);
      } else {
        setBreakElapsed(0);
      }
      
      const workingTime = Math.max(0, totalElapsed - previousBreakMinutes - currentBreakMinutes);
      setElapsed(workingTime);
    };
    updateElapsed();
    const interval = setInterval(updateElapsed, 1000);
    return () => clearInterval(interval);
  }, [activeShift.clockInTime, activeShift.breakMinutes, activeShift.breakStartTime]);

  return (
    <Card 
      className={`px-3 py-2 mb-2 w-full min-w-0 max-w-md ${isOnBreak ? "bg-amber-500/10 border-amber-500/20" : "bg-primary/10 border-primary/20"}`}
      data-testid="banner-clocked-in"
    >
      <div className="flex items-center gap-2">
        <div className={`h-6 w-6 rounded-full flex items-center justify-center shrink-0 ${
          isOnBreak ? "bg-amber-500/20" : "bg-primary/20"
        }`}>
          {isOnBreak ? (
            <Coffee className="h-3.5 w-3.5 text-amber-600 dark:text-amber-400" />
          ) : (
            <Clock className="h-3.5 w-3.5 text-primary" />
          )}
        </div>
        <div className="flex-1 min-w-0">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-semibold text-foreground">
              {isOnBreak ? "On Break" : "Clocked In"}
            </span>
            <LocationBadge 
              type={activeShift.locationType} 
              size="sm"
            />
          </div>
          <div className="text-[11px] text-muted-foreground flex items-center gap-1 mt-0.5 flex-wrap">
            <span>Since {formatTime(activeShift.clockInTime)}</span>
            <span className="text-muted-foreground/50">·</span>
            <span className="font-medium text-foreground">{formatDuration(elapsed)}</span>
            {(isOnBreak || (activeShift.breakMinutes && activeShift.breakMinutes > 0)) && (
              <>
                <span className="text-muted-foreground/50">·</span>
                <span className="text-amber-600 dark:text-amber-400">
                  {isOnBreak 
                    ? `${formatDuration(breakElapsed)} break`
                    : `${formatDuration(activeShift.breakMinutes || 0)} break`
                  }
                </span>
              </>
            )}
          </div>
        </div>
      </div>
      
      {(projectName || address) && (
        <div className="mt-1 min-w-0">
          {address ? (
            <a
              href={`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(address)}`}
              target="_blank"
              rel="noopener noreferrer"
              className="flex min-w-0 items-center gap-1 text-[11px] text-green-600 hover:text-green-700 dark:text-green-500 dark:hover:text-green-400"
              title={[projectName, address].filter(Boolean).join(" — ")}
              data-testid="link-clock-in-address"
            >
              <MapPin className="h-3 w-3 shrink-0" />
              <span className="truncate hover:underline">{[projectName, address].filter(Boolean).join(" — ")}</span>
            </a>
          ) : <p className="truncate text-[11px] text-muted-foreground" title={projectName}>{projectName}</p>}
        </div>
      )}
    </Card>
  );
}
