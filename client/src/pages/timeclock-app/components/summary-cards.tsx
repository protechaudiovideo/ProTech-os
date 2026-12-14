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

  return (
    <div className="grid grid-cols-2 gap-x-4 gap-y-1">
      {stats.map((stat, index) => {
        const Icon = stat.icon;
        const isTotal = index === 0;
        return (
          <div
            key={stat.label}
            className={`${isTotal ? 'col-span-2 bg-surface-sunk rounded-xl px-4 py-3' : 'p-2'}`}
            data-testid={`stat-${stat.label.toLowerCase().replace(/\s/g, '-')}`}
          >
            <div className="flex items-center gap-2 mb-1">
              <Icon className={`h-4 w-4 ${stat.className}`} />
              <span className="text-xs font-medium text-muted-foreground">
                {stat.label}
              </span>
            </div>
            <div className={`font-bold tabular-nums ${isTotal ? "text-[28px] leading-8 tracking-[-0.02em]" : "text-lg"}`}>
              {stat.value}
            </div>
            {stat.subtitle && (
              <div className="text-xs text-muted-foreground mt-0.5">
                {stat.subtitle}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
