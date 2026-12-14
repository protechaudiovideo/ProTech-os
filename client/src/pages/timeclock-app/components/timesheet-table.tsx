import { Card } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { LocationBadge } from "@/pages/timeclock-app/components/location-badge";
import { formatTime, formatDate, formatDuration, calculateDuration, isSameDay, getWeekDates, getLocationLabel } from "@/pages/timeclock-app/lib/utils";
import type { TimeEntryWithProject } from "@shared/schema/timeclock";
import { Building2, Car, Clock, HardHat, Laptop, MapPin, Users, Wrench } from "lucide-react";
import { Figure, ListGroup, StatusBadge } from "@/components/ds";

const LOCATION_ICONS: Record<string, typeof Clock> = {
  drive: Car, warehouse: Building2, "on-site": HardHat, "service-call": Wrench, remote: Laptop, consultation: Users,
};

interface TimesheetTableProps {
  entries: TimeEntryWithProject[];
  weekStart: Date;
}

export function TimesheetTable({ entries, weekStart }: TimesheetTableProps) {
  const weekDates = getWeekDates(weekStart);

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
      <Card className="hidden overflow-hidden rounded-xl border-line bg-surface shadow-card md:block" data-testid="card-timesheet-desktop">
        <div className="overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow className="bg-surface-sunk">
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
                      <TableCell colSpan={5} className="text-small text-ink-muted">
                        No entries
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
                        {dayTotal > 0 && (
                          <div className="mt-1 text-small text-ink-muted">
                            Total <Figure className="text-small" muted>{formatDuration(dayTotal)}</Figure>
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
                            className="flex max-w-[180px] items-center gap-1 text-small text-brand hover:underline"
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
                        <StatusBadge tone="info">Active</StatusBadge>
                      )}
                    </TableCell>
                    <TableCell className="text-right">
                      {entry.clockOutTime ? (
                        <div className="flex flex-col items-end">
                          <Figure className="whitespace-nowrap">{formatDuration(calculateDuration(entry.clockInTime, entry.clockOutTime) - (entry.breakMinutes || 0))}</Figure>
                          {(entry.breakMinutes ?? 0) > 0 && (
                            <span className="text-xs text-amber-600 dark:text-amber-400">
                              ({formatDuration(entry.breakMinutes ?? 0)} break)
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

      {/* Phones (D-45): each day is a list group, each entry a row with its hours as a figure. */}
      <div className="md:hidden" data-testid="card-timesheet-mobile">
        {weekDates.map((date, dayIndex) => {
          const dayEntries = getEntriesForDay(date);
          const dayTotal = getDayTotal(date);
          const isToday = isSameDay(date, new Date());

          return (
            <ListGroup
              key={date.toISOString()}
              testId={`card-day-${dayIndex}`}
              title={<span className={isToday ? "text-brand" : undefined}>{formatDate(date)}{isToday ? " · Today" : ""}</span>}
              action={dayTotal > 0 ? <span className="text-small text-ink-muted"><Figure className="text-small">{formatDuration(dayTotal)}</Figure> total</span> : undefined}
            >
              {dayEntries.length === 0 ? (
                <li className="flex min-h-11 items-center px-4 py-2 text-small text-ink-muted">No entries</li>
              ) : dayEntries.map((entry) => {
                const option = LOCATION_ICONS[entry.locationType] ?? Clock;
                const Icon = option;
                const worked = entry.clockOutTime ? calculateDuration(entry.clockInTime, entry.clockOutTime) - (entry.breakMinutes || 0) : 0;
                return (
                  <li key={entry.id} className="flex min-h-11 items-start gap-3 px-4 py-3" data-testid={`mobile-entry-${entry.id}`}>
                    <span aria-hidden className={`flex size-9 shrink-0 items-center justify-center rounded-xl ${entry.clockOutTime ? "bg-surface-sunk text-ink-muted" : "bg-brand-soft text-brand-ink"}`}>
                      <Icon className="size-[18px]" />
                    </span>
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-[15px] font-semibold leading-[22px] text-ink">{entry.project?.name || getLocationLabel(entry.locationType)}</p>
                      <p className="truncate text-small text-ink-muted">
                        {[getLocationLabel(entry.locationType), `${formatTime(entry.clockInTime)} – ${entry.clockOutTime ? formatTime(entry.clockOutTime) : "now"}`].join(" · ")}
                      </p>
                      {entry.address && (
                        <a
                          href={`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(entry.address)}`}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="flex min-w-0 items-center gap-1 text-small text-brand"
                          data-testid={`link-address-mobile-${entry.id}`}
                        >
                          <MapPin className="h-3 w-3 shrink-0" />
                          <span className="truncate">{entry.address}</span>
                        </a>
                      )}
                      {entry.notes && <p className="truncate text-small text-ink-muted">{entry.notes}</p>}
                    </div>
                    <div className="flex shrink-0 flex-col items-end gap-0.5">
                      {entry.clockOutTime ? (
                        <>
                          <Figure>{formatDuration(worked)}</Figure>
                          {entry.breakMinutes != null && entry.breakMinutes > 0 && (
                            <span className="text-small text-warn">{formatDuration(entry.breakMinutes)} break</span>
                          )}
                        </>
                      ) : (
                        <StatusBadge tone="info">Active</StatusBadge>
                      )}
                    </div>
                  </li>
                );
              })}
            </ListGroup>
          );
        })}
      </div>
    </>
  );
}
