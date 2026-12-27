import { EditLunch, useLunches } from "./paid-lunch";
import { getPayrollDateKey } from "@shared/timeclock/payroll-period";
import { Button } from "@/components/ui/button";
import { format } from "date-fns";
import { leaveLabel, ptoHours, type PtoRequest } from "@/pages/timeclock-app/hooks/use-pto";
import { Card } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { LocationBadge } from "@/pages/timeclock-app/components/location-badge";
import { formatTime, formatDate, formatDuration, calculateDuration, isSameDay, getWeekDates } from "@/pages/timeclock-app/lib/utils";
import type { TimeEntryWithProject } from "@shared/schema/timeclock";
import { Clock, MapPin } from "lucide-react";

interface TimesheetTableProps {
  entries: TimeEntryWithProject[];
  leave: PtoRequest[];
  weekStart: Date;
}

export function TimesheetTable({ entries, weekStart, leave }: TimesheetTableProps) {
  const weekDates = getWeekDates(weekStart);
  const lunches = useLunches(getPayrollDateKey(weekStart), getPayrollDateKey(weekDates[6]!), false, entries.length > 0);
  const lunch = (rows: TimeEntryWithProject[]) => {
    const entry = rows.find(row => row.clockOutTime);
    if (!entry) return null;
    const date = getPayrollDateKey(entry.clockInTime);
    if (lunches.isError) return <Button variant="link" size="inline" onClick={() => void lunches.refetch()}>Retry lunch</Button>;
    return lunches.data && <EditLunch date={date} saved={lunches.data.find(row => row.date === date)} />;
  };

  // Paid leave is never a shift. Preserve actual work entries and totals if someone comes in later.
  const paidLeave = (date: Date) => {
    const day = leave.find(row => row.date === format(date, "yyyy-MM-dd"));
    if (!day) return null;
    return <p className="text-[13px] font-medium text-brand-ink" data-testid={`paid-leave-${day.date}`}>
      {leaveLabel(day.leaveType)} · {ptoHours(day.minutes)} paid hours
    </p>;
  };

  const getEntriesForDay = (date: Date) => {
    return entries
      .filter(entry => isSameDay(entry.clockInTime, date))
      .sort((a, b) => new Date(a.clockInTime).getTime() - new Date(b.clockInTime).getTime()
        || a.id.localeCompare(b.id));
  };

  const getDayTotal = (date: Date) => {
    const dayEntries = getEntriesForDay(date);
    return dayEntries.reduce((acc, entry) => {
      if (!entry.clockOutTime) return acc;
      return acc + calculateDuration(entry.clockInTime, entry.clockOutTime) - (entry.breakMinutes || 0);
    }, 0);
  };

  return (
    <>
      <Card className="hidden md:block overflow-hidden" data-testid="card-timesheet-desktop">
        <div className="overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow className="bg-muted/50">
                <TableHead className="w-28 font-semibold">Date</TableHead>
                <TableHead className="font-semibold">Location</TableHead>
                <TableHead className="w-24 font-semibold">Clock In</TableHead>
                <TableHead className="w-24 font-semibold">Clock Out</TableHead>
                <TableHead className="w-20 font-semibold text-right">Hours</TableHead>
                <TableHead className="font-semibold">Notes</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {weekDates.map((date, dayIndex) => {
                const dayEntries = getEntriesForDay(date);
                const dayTotal = getDayTotal(date);
                const absence = paidLeave(date);
                const isToday = isSameDay(date, new Date());

                if (dayEntries.length === 0) {
                  return (
                    <TableRow 
                      key={date.toISOString()} 
                      className={isToday ? "bg-primary/5" : undefined}
                      data-testid={`row-day-${dayIndex}`}
                    >
                      <TableCell className="font-medium">
                        <div className={isToday ? "text-primary font-semibold" : ""}>
                          {formatDate(date)}
                        </div>
                      </TableCell>
                      <TableCell colSpan={5} className="text-muted-foreground text-sm">
                        {absence ?? "No entries"}
                      </TableCell>
                    </TableRow>
                  );
                }

                return dayEntries.map((entry, entryIndex) => (
                  <TableRow 
                    key={entry.id} 
                    className={isToday ? "bg-primary/5" : undefined}
                    data-testid={`row-entry-${entry.id}`}
                  >
                    {entryIndex === 0 && (
                      <TableCell 
                        className="font-medium align-top" 
                        rowSpan={dayEntries.length}
                      >
                        <div className={isToday ? "text-primary font-semibold" : ""}>
                          {formatDate(date)}
                        </div>
                        {absence}
                        {lunch(dayEntries)}
                        {dayTotal > 0 && (
                          <div className="text-xs text-muted-foreground mt-1">
                            Worked: {formatDuration(dayTotal)}
                          </div>
                        )}
                      </TableCell>
                    )}
                    <TableCell>
                      <LocationBadge 
                        type={entry.locationType} 
                        projectName={entry.project?.name}
                        size="sm"
                      />
                    </TableCell>
                    <TableCell className="tabular-nums text-sm">
                      <div className="flex flex-col gap-0.5">
                        <span>{formatTime(entry.clockInTime)}</span>
                        {entry.address && (
                          <a
                            href={`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(entry.address)}`}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="text-xs text-green-600 hover:text-green-700 dark:text-green-500 dark:hover:text-green-400 hover:underline flex items-center gap-1 max-w-[180px]"
                            onClick={(e) => e.stopPropagation()}
                            data-testid={`link-address-timesheet-${entry.id}`}
                          >
                            <MapPin className="h-3 w-3 shrink-0" />
                            <span className="truncate">{entry.address}</span>
                          </a>
                        )}
                      </div>
                    </TableCell>
                    <TableCell className="tabular-nums text-sm">
                      {entry.clockOutTime ? (
                        formatTime(entry.clockOutTime)
                      ) : (
                        <span className="flex items-center gap-1 text-primary">
                          <Clock className="h-3 w-3 animate-pulse" />
                          Active
                        </span>
                      )}
                    </TableCell>
                    <TableCell className="text-right tabular-nums font-medium text-sm">
                      {entry.clockOutTime ? (
                        <div className="flex flex-col items-end">
                          <span>{formatDuration(calculateDuration(entry.clockInTime, entry.clockOutTime) - (entry.breakMinutes || 0))}</span>
                          {(entry.breakMinutes ?? 0) > 0 && (
                            <span className="text-xs text-amber-600 dark:text-amber-400">
                              ({formatDuration(entry.breakMinutes ?? 0)} unpaid)
                            </span>
                          )}
                        </div>
                      ) : "—"}
                    </TableCell>
                    <TableCell className="text-sm text-muted-foreground max-w-[200px] truncate">
                      {entry.notes || "—"}
                    </TableCell>
                  </TableRow>
                ));
              })}
            </TableBody>
          </Table>
        </div>
      </Card>

      {/* D-48 clean-up: on phones the week is one grouped list (a small day header with its total, then one compact
          row per entry: the job name in full, the location and times, the hours at the right), not a card per day. */}
      <div className="md:hidden overflow-hidden rounded-xl border border-line bg-surface" data-testid="card-timesheet-mobile">
        {weekDates.map((date, dayIndex) => {
          const dayEntries = getEntriesForDay(date);
          const dayTotal = getDayTotal(date);
          const absence = paidLeave(date);
          const isToday = isSameDay(date, new Date());

          return (
            <section
              key={date.toISOString()}
              className="border-b border-line last:border-b-0"
              data-testid={`card-day-${dayIndex}`}
            >
              <div className={`flex items-center justify-between gap-2 px-3 ${isToday ? "bg-brand-soft" : "bg-surface-sunk/60"}`}>
                <div className={`py-1.5 text-[13px] font-semibold leading-[18px] ${isToday ? "text-brand-ink" : "text-ink"}`}>
                  {formatDate(date)}
                </div>
                {lunch(dayEntries)}
                {dayEntries.length === 0 && !absence ? (
                  <div className="text-[12px] leading-4 text-ink-muted">No entries</div>
                ) : dayTotal > 0 && (
                  <div className="text-[12px] font-medium leading-4 text-ink-muted tabular-nums">
                    {formatDuration(dayTotal)}<span className="hidden sm:inline"> worked</span>
                  </div>
                )}
              </div>

              {absence && <div className="px-3 py-2">{absence}</div>}
              {dayEntries.map((entry) => (
                <div
                  key={entry.id}
                  className="flex items-start justify-between gap-3 border-t border-line px-3 py-2 first:border-t-0"
                  data-testid={`mobile-entry-${entry.id}`}
                >
                  <div className="min-w-0 flex-1 space-y-0.5">
                    {entry.project?.name && (
                      <div className="text-[14px] font-medium leading-5 text-ink [overflow-wrap:anywhere]">{entry.project.name}</div>
                    )}
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[12px] leading-4 text-ink-muted">
                      <LocationBadge type={entry.locationType} size="sm" className="px-1.5 py-0 text-[11px] leading-[18px]" />
                      <span className="tabular-nums">
                        {formatTime(entry.clockInTime)} – {entry.clockOutTime ? formatTime(entry.clockOutTime) : "In progress"}
                      </span>
                    </div>
                    {entry.address && (
                      <a
                        href={`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(entry.address)}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="flex min-w-0 items-center gap-1 text-[12px] leading-4 text-ink-muted hover:text-brand hover:underline"
                        data-testid={`link-address-mobile-${entry.id}`}
                      >
                        <MapPin className="h-3 w-3 shrink-0" />
                        <span className="truncate">{entry.address}</span>
                      </a>
                    )}
                    {entry.notes && (
                      <div className="truncate text-[12px] leading-4 text-ink-muted">
                        {entry.notes}
                      </div>
                    )}
                  </div>
                  <div className="shrink-0 text-right text-[14px] font-semibold leading-5 tabular-nums text-ink">
                    {entry.clockOutTime ? (
                      <div className="flex flex-col items-end">
                        <span>{formatDuration(calculateDuration(entry.clockInTime, entry.clockOutTime) - (entry.breakMinutes || 0))}</span>
                        {(entry.breakMinutes ?? 0) > 0 && (
                          <span className="text-[11px] font-normal leading-4 text-warn">
                            ({formatDuration(entry.breakMinutes ?? 0)} unpaid)
                          </span>
                        )}
                      </div>
                    ) : (
                      <span className="flex items-center gap-1 text-brand">
                        <Clock className="h-3 w-3 animate-pulse" />
                        Active
                      </span>
                    )}
                  </div>
                </div>
              ))}
            </section>
          );
        })}
      </div>
    </>
  );
}
