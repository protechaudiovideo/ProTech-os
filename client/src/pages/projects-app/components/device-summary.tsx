import React from "react";
import type { DeviceSummary } from "@/pages/projects-app/lib/device-summary";

interface DeviceSummaryListProps {
  summaries: DeviceSummary[];
}

interface SummaryMetricProps {
  label: string;
  value: number;
  total: number;
  className?: string;
}

function SummaryMetric({
  label,
  value,
  total,
  className = "",
}: SummaryMetricProps) {
  const staged = label === "Staged" && value > 0;
  return (
    <div
      className={`flex items-baseline gap-1.5 ${staged ? "text-ok" : ""} ${className}`}
      data-testid={`device-summary-${label.toLowerCase().replace(/\s+/g, "-")}`}
    >
      <span className={`text-[0.7rem] ${staged ? "text-ok" : "text-muted-foreground"}`}>{label}</span>
      <span className="font-semibold tabular-nums">{value}/{total}</span>
    </div>
  );
}

export function DeviceSummaryList({ summaries }: DeviceSummaryListProps) {
  return (
    <div data-testid="all-devices-list">
      <div className="hidden overflow-hidden rounded-md border md:block">
        <div className="grid grid-cols-[minmax(180px,1.5fr)_70px_repeat(3,minmax(90px,0.8fr))] gap-3 border-b bg-muted/30 px-4 py-2.5 text-xs font-medium text-muted-foreground">
          <span>Device</span>
          <span className="text-center">Total</span>
          <span className="text-ok">Staged</span>
          <span>At locker</span>
          <span>Installed</span>
        </div>
        <div className="divide-y">
          {summaries.map((summary) => (
            <div
              key={summary.key}
              className="grid grid-cols-[minmax(180px,1.5fr)_70px_repeat(3,minmax(90px,0.8fr))] items-center gap-3 px-4 py-3 text-sm"
              data-testid="device-summary-row"
            >
              <p className="truncate font-medium" title={summary.name}>
                {summary.name}
              </p>
              <span className="text-center font-semibold tabular-nums">{summary.total}</span>
              <SummaryMetric label="Staged" value={summary.staged} total={summary.total} />
              <SummaryMetric label="At locker" value={summary.atLocker} total={summary.total} />
              <SummaryMetric label="Installed" value={summary.installed} total={summary.total} />
            </div>
          ))}
        </div>
      </div>

      <div className="space-y-3 p-3 md:hidden">
        {summaries.map((summary) => (
          <div
            key={summary.key}
            className="rounded-md border bg-card px-4 py-3"
            data-testid="device-summary-row"
          >
            <div className="flex items-center justify-between gap-3">
              <p className="min-w-0 truncate text-sm font-medium" title={summary.name}>
                {summary.name}
              </p>
              <div className="flex shrink-0 items-baseline gap-1">
                <span className="text-[0.7rem] text-muted-foreground">Required</span>
                <span className="text-sm font-semibold tabular-nums">{summary.total}</span>
              </div>
            </div>
            <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">
              <SummaryMetric label="Staged" value={summary.staged} total={summary.total} />
              <SummaryMetric label="Locker" value={summary.atLocker} total={summary.total} />
              <SummaryMetric label="Installed" value={summary.installed} total={summary.total} />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}