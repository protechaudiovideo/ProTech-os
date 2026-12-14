// The clocked-in state at the top of Time Clock (D-45 redesign): the page title says the state ("Clocked in" or
// "On break"), the time worked so far is the big number, and one line says since when, the location type and the
// job (its address opens in Maps). Kept compact so Clock out stays on the first phone screen.
import { MapPin } from "lucide-react";
import { formatTime, formatDuration, calculateDuration, getLocationLabel } from "@/pages/timeclock-app/lib/utils";
import type { TimeEntryWithProject } from "@shared/schema/timeclock";
import { useEffect, useState } from "react";

interface ClockStatusBannerProps {
  activeShift: TimeEntryWithProject;
}

/** Worked time as a running clock: 3:07:42. */
function clockFace(minutes: number) {
  const total = Math.max(0, Math.floor(minutes * 60));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

export function ClockStatusBanner({ activeShift }: ClockStatusBannerProps) {
  const [elapsed, setElapsed] = useState(0);
  const [breakElapsed, setBreakElapsed] = useState(0);

  const isOnBreak = !!activeShift.breakStartTime;
  const address = activeShift.address || activeShift.project?.address;
  const projectName = activeShift.project?.name;
  const pastBreak = activeShift.breakMinutes || 0;

  useEffect(() => {
    const updateElapsed = () => {
      const totalElapsed = calculateDuration(activeShift.clockInTime, new Date());
      let currentBreakMinutes = 0;
      if (activeShift.breakStartTime) {
        currentBreakMinutes = calculateDuration(activeShift.breakStartTime, new Date());
        setBreakElapsed(currentBreakMinutes);
      } else {
        setBreakElapsed(0);
      }
      setElapsed(Math.max(0, totalElapsed - pastBreak - currentBreakMinutes));
    };
    updateElapsed();
    const interval = setInterval(updateElapsed, 1000);
    return () => clearInterval(interval);
  }, [activeShift.clockInTime, pastBreak, activeShift.breakStartTime]);

  const breakText = isOnBreak ? `${formatDuration(breakElapsed)} break` : pastBreak > 0 ? `${formatDuration(pastBreak)} break` : null;
  const where = getLocationLabel(activeShift.locationType);
  // The job's name fits a phone line; the full address is in the link's title and opens in Maps.
  const line = [where, projectName || address].filter(Boolean).join(" · ");
  const full = [where, projectName, address].filter(Boolean).join(" · ");

  return (
    <section className="mb-4 flex w-full min-w-0 items-start justify-between gap-3" data-testid="banner-clocked-in" aria-live="polite">
      <div className="min-w-0 flex-1">
        <h1 className="flex items-center gap-2 text-display text-ink">
          <span aria-hidden className={`size-2.5 shrink-0 rounded-full ${isOnBreak ? "bg-warn" : "bg-ok"}`} />
          {isOnBreak ? "On break" : "Clocked in"}
        </h1>
        {address ? (
          <a
            href={`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(address)}`}
            target="_blank"
            rel="noopener noreferrer"
            className="flex min-h-8 min-w-0 items-center gap-1.5 text-small font-medium text-brand"
            title={full}
            data-testid="link-clock-in-address"
          >
            <MapPin className="h-4 w-4 shrink-0" />
            <span className="truncate">{line}</span>
          </a>
        ) : <p className="flex min-h-8 items-center truncate text-small font-medium text-ink" title={line}>{line}</p>}
      </div>
      <div className="shrink-0 text-right">
        <span className="block font-mono text-[30px] font-semibold leading-[34px] tabular-nums text-ink" data-testid="text-elapsed" aria-label={`Worked ${formatDuration(elapsed)}`}>
          {clockFace(elapsed)}
        </span>
        <span className="block text-small text-ink-muted">Since {formatTime(activeShift.clockInTime)}</span>
        {breakText && <span className="block text-small text-warn">{breakText}</span>}
      </div>
    </section>
  );
}
