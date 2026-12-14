import { Clock, Building2, Laptop, HardHat, Wrench, Car, Users } from "lucide-react";
import { formatHours } from "@/pages/timeclock-app/lib/utils";
import { Figure, ListGroup, ListRow } from "@/components/ds";
import type { TimeEntryWithProject } from "@shared/schema/timeclock";
import { calculateDuration } from "@/pages/timeclock-app/lib/utils";
import { computeDriveExclusionsForUser } from "@shared/timeclock/drive-time";
import { computeOvertimeBreakdown } from "@shared/timeclock/weekly-hours";

interface SummaryCardsProps {
  entries: TimeEntryWithProject[];
  driveTimeAllowance?: number;
}

export interface WeekSummary {
  workedMinutes: number;
  overtimeMinutes: number;
  excludedDriveMinutes: number;
  totalDriveMinutes: number;
  countedDriveMinutes: number;
  byType: Record<string, number>;
}

/** The week's hours by the one rule (the paycheck rule, D-11/D-12). */
export function summarizeWeek(entries: TimeEntryWithProject[], driveTimeAllowance = 45): WeekSummary {
  const completedEntries = entries.filter(e => e.clockOutTime);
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
  return {
    workedMinutes: breakdown.reduce((sum, b) => sum + b.workedMinutes, 0),
    overtimeMinutes: breakdown.reduce((sum, b) => sum + b.overtimeMinutes, 0),
    excludedDriveMinutes, totalDriveMinutes, countedDriveMinutes, byType,
  };
}

/**
 * The week's hours by location (D-45 redesign): list rows with the hours as figures. The headline numbers (work
 * hours, overtime, drive time) are in the page header; work hours stay first here with how they were counted.
 */
export function SummaryCards({ entries, driveTimeAllowance = 45 }: SummaryCardsProps) {
  const w = summarizeWeek(entries, driveTimeAllowance);
  const workSubtitle = [
    w.excludedDriveMinutes > 0 ? `${formatHours(w.excludedDriveMinutes)} drive excluded` : null,
    w.overtimeMinutes > 0 ? `${formatHours(w.overtimeMinutes)} overtime` : null,
  ].filter(Boolean).join(" · ") || "Sunday to Saturday, after breaks";

  const rows: Array<{ label: string; minutes: number; icon: typeof Clock; meta?: string; tone?: "info" }> = [
    { label: "Work Hours", minutes: w.workedMinutes, icon: Clock, meta: workSubtitle, tone: "info" },
    { label: "Warehouse", minutes: w.byType.warehouse || 0, icon: Building2 },
    { label: "Remote", minutes: w.byType.remote || 0, icon: Laptop },
    { label: "On-Site", minutes: w.byType["on-site"] || 0, icon: HardHat },
    { label: "Service Call", minutes: w.byType["service-call"] || 0, icon: Wrench },
    { label: "Consultation", minutes: w.byType["consultation"] || 0, icon: Users },
    {
      label: "Drive Time", minutes: w.totalDriveMinutes, icon: Car,
      meta: w.countedDriveMinutes > 0 ? `${formatHours(w.countedDriveMinutes)} counts toward hours` : w.totalDriveMinutes > 0 ? "Excluded from work hours" : undefined,
    },
  ];

  return (
    <ListGroup title="This week by location" testId="summary-week">
      {rows.map((row) => (
        <ListRow
          key={row.label}
          testId={`stat-${row.label.toLowerCase().replace(/\s/g, '-')}`}
          icon={row.icon}
          tone={row.tone ?? "neutral"}
          title={row.label}
          meta={row.meta}
          end={<Figure muted={row.minutes === 0}>{formatHours(row.minutes)}</Figure>}
        />
      ))}
    </ListGroup>
  );
}
