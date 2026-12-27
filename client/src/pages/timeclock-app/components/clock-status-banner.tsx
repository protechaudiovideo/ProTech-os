import { MapPin, Coffee } from "lucide-react";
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
  const address = activeShift.address || (activeShift.locationType === "remote" ? null : activeShift.project?.address);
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

  // D-47 clean-up: a status line, not a boxed card. "Clocked In since 7:42 AM" and the elapsed time, then the job.
  const breakText = isOnBreak
    ? `${formatElapsed(breakElapsed)} break`
    : activeShift.breakMinutes && activeShift.breakMinutes > 0 ? `${formatElapsed(activeShift.breakMinutes)} break` : null;
  const job = [projectName, address].filter(Boolean).join(" — ");
  return (
    <div className="mb-3 w-full min-w-0 max-w-md" data-testid="banner-clocked-in">
      <div className="flex items-center justify-between gap-3">
        <p className="flex min-w-0 flex-wrap items-center gap-x-1.5 text-[13px] leading-[18px]">
          <span className={`h-2 w-2 shrink-0 rounded-full ${isOnBreak ? "bg-warn" : "bg-ok"}`} aria-hidden="true" />
          <span className={`font-semibold ${isOnBreak ? "text-warn" : "text-ok"}`}>{isOnBreak ? "On Break" : "Clocked In"}</span>
          <span className="text-ink-muted">since {formatTime(activeShift.clockInTime)}</span>
          {breakText && <span className="flex items-center gap-1 text-warn"><Coffee className="h-3 w-3" />{breakText}</span>}
        </p>
        <p className="shrink-0 text-[22px] font-semibold leading-7 tracking-[-0.02em] text-ink tabular-nums" title={`Worked ${formatDuration(elapsed)}`}>
          {formatElapsed(elapsed)}
        </p>
      </div>
      <div className="mt-0.5 flex min-w-0 items-center gap-1.5">
        <LocationBadge type={activeShift.locationType} size="sm" className="shrink-0 px-1.5 py-0 text-[11px] leading-[18px]" />
        {job && (address ? (
          <a
            href={`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(address)}`}
            target="_blank"
            rel="noopener noreferrer"
            className="flex min-w-0 items-center gap-1 text-[12px] leading-4 text-ink-muted hover:text-brand"
            title={job}
            data-testid="link-clock-in-address"
          >
            <MapPin className="h-3 w-3 shrink-0" />
            <span className="truncate hover:underline">{job}</span>
          </a>
        ) : <p className="min-w-0 truncate text-[12px] leading-4 text-ink-muted" title={projectName}>{projectName}</p>)}
      </div>
    </div>
  );
}

/** "2h 05m", or "12m" under an hour. */
function formatElapsed(minutes: number) {
  const total = Math.max(0, Math.floor(minutes));
  const h = Math.floor(total / 60);
  const m = total % 60;
  return h > 0 ? `${h}h ${String(m).padStart(2, "0")}m` : `${m}m`;
}
