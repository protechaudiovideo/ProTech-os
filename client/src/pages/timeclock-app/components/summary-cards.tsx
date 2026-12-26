import { Button } from '@/components/ui/button';
import { useState } from "react";
import { Clock, Building2, Laptop, HardHat, Wrench, Car, Users } from "lucide-react";
import { formatHours } from "@/pages/timeclock-app/lib/utils";
import type { TimeEntryWithProject } from "@shared/schema/timeclock";
import { calculateDuration } from "@/pages/timeclock-app/lib/utils";
import { computeDriveExclusionsForUser } from "@shared/timeclock/drive-time";
import { computeOvertimeBreakdown } from "@shared/timeclock/weekly-hours";

interface SummaryCardsProps {
  entries: TimeEntryWithProject[];
  driveTimeAllowance?: number;
}

export function SummaryCards({ entries, driveTimeAllowance = 45 }: SummaryCardsProps) {
  const completedEntries = entries.filter(e => e.clockOutTime);

  const totalMinutes = completedEntries.reduce((acc, entry) => {
    return acc + Math.max(0, calculateDuration(entry.clockInTime, entry.clockOutTime) - (entry.breakMinutes || 0));
  }, 0);

  const byType = completedEntries.reduce((acc, entry) => {
    const duration = Math.max(0, calculateDuration(entry.clockInTime, entry.clockOutTime) - (entry.breakMinutes || 0));
    acc[entry.locationType] = (acc[entry.locationType] || 0) + duration;
    return acc;
  }, {} as Record<string, number>);

  const driveExclusions = computeDriveExclusionsForUser(completedEntries, driveTimeAllowance);
  const totalDriveMinutes = byType.drive || 0;
  const excludedDriveMinutes = Array.from(driveExclusions.values()).reduce((a, b) => a + b, 0);
  const countedDriveMinutes = Math.max(0, totalDriveMinutes - excludedDriveMinutes);
  // ProTech OS (Ben, D-11/D-12): work hours and overtime by the one rule (the paycheck rule): per entry, rounded
  // minutes after breaks, less the drive-time exclusion; over 40 hours in the Sunday–Saturday week is overtime.
  const breakdown = Array.from(computeOvertimeBreakdown(completedEntries, () => driveTimeAllowance).values());
  const adjustedTotal = breakdown.reduce((sum, b) => sum + b.workedMinutes, 0);
  const overtimeMinutes = breakdown.reduce((sum, b) => sum + b.overtimeMinutes, 0);
  void totalMinutes;
  const workSubtitle = [
    excludedDriveMinutes > 0 ? `${formatHours(excludedDriveMinutes)} drive excluded` : null,
    overtimeMinutes > 0 ? `${formatHours(overtimeMinutes)} overtime` : null,
  ].filter(Boolean).join(" · ") || undefined;

  const stats = [
    {
      label: "Work Hours",
      value: formatHours(adjustedTotal),
      subtitle: workSubtitle,
      icon: Clock,
      className: "text-primary"
    },
    {
      label: "Warehouse",
      value: formatHours(byType.warehouse || 0),
      icon: Building2,
      className: "text-muted-foreground"
    },
    {
      label: "Remote",
      value: formatHours(byType.remote || 0),
      icon: Laptop,
      className: "text-chart-2"
    },
    {
      label: "On-Site",
      value: formatHours(byType["on-site"] || 0),
      icon: HardHat,
      className: "text-chart-4"
    },
    {
      label: "Service Call",
      value: formatHours(byType["service-call"] || 0),
      icon: Wrench,
      className: "text-chart-5"
    },
    {
      label: "Consultation",
      value: formatHours(byType["consultation"] || 0),
      icon: Users,
      className: "text-chart-1"
    },
    {
      label: "Drive Time",
      value: formatHours(totalDriveMinutes),
      subtitle: countedDriveMinutes > 0 ? `${formatHours(countedDriveMinutes)} counts toward hours` : totalDriveMinutes > 0 ? "excluded from work hours" : undefined,
      icon: Car,
      className: "text-chart-3"
    },
  ];

  // D-48 clean-up: one slim panel, the week's work hours on one line, then each kind of time in a tight grid.
  const [all, setAll] = useState(false);
  const [total, ...kinds] = stats;
  const recorded = kinds.filter(k => k.value !== formatHours(0));
  const TotalIcon = total.icon;
  return (
    <div className="overflow-hidden rounded-xl border border-line bg-surface">
      <div className="flex items-center justify-between gap-3 px-3 py-2.5" data-testid={`stat-${total.label.toLowerCase().replace(/\s/g, '-')}`}>
        <div className="min-w-0">
          <div className="flex items-center gap-1.5 text-[13px] font-medium leading-[18px] text-ink">
            <TotalIcon className={`h-3.5 w-3.5 ${total.className}`} />
            {total.label}
          </div>
          {total.subtitle && <div className="text-[12px] leading-4 text-ink-muted">{total.subtitle}</div>}
        </div>
        <div className="shrink-0 text-[24px] font-semibold leading-7 tracking-[-0.02em] tabular-nums text-ink">{total.value}</div>
      </div>
      <div className="grid grid-cols-3 border-t border-line">
        {(all ? kinds : recorded).map((stat, index) => {
          const Icon = stat.icon;
          return (
            <div
              key={stat.label}
              className={`min-w-0 px-3 py-2 ${index % 3 !== 0 ? "border-l border-line" : ""} ${index >= 3 ? "border-t border-line" : ""}`}
              data-testid={`stat-${stat.label.toLowerCase().replace(/\s/g, '-')}`}
            >
              <div className="flex min-w-0 items-center gap-1 text-[11px] font-medium leading-4 text-ink-muted">
                <Icon className={`h-3 w-3 shrink-0 ${stat.className}`} />
                <span className="truncate">{stat.label}</span>
              </div>
              <div className="text-[15px] font-semibold leading-5 tabular-nums text-ink">{stat.value}</div>
              {stat.subtitle && <div className="text-[11px] leading-[14px] text-ink-muted">{stat.subtitle}</div>}
            </div>
          );
        })}
      </div>
      {recorded.length < kinds.length && <Button variant="link" size="inline" type="button" className="min-h-10 w-full border-t" aria-expanded={all} onClick={() => setAll(v => !v)}>
        {all ? 'Hide empty categories' : 'Show all time categories'}
      </Button>}
    </div>
  );
}
