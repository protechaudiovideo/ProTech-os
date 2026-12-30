import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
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
      <div className="hidden rounded-md border md:block">
        <Table density="compact-tablet" aria-label="Device quantities" className="whitespace-nowrap tabular-nums">
          <TableHeader className="bg-muted/30">
            <TableRow>
              <TableHead scope="col" className="lg:pl-4">Device</TableHead>
              <TableHead scope="col" className="text-right">Total</TableHead>
              <TableHead scope="col" className="text-right text-ok">Staged</TableHead>
              <TableHead scope="col" className="text-right">At locker</TableHead>
              <TableHead scope="col" className="text-right lg:pr-4">Installed</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {summaries.map(summary => (
              <TableRow key={summary.key} data-testid="device-summary-row" className="text-right font-semibold">
                <TableCell className="w-full min-w-28 max-w-0 truncate text-left font-medium lg:pl-4" title={summary.name}>
                  {summary.name}
                </TableCell>
                <TableCell>{summary.total}</TableCell>
                <TableCell data-testid="device-summary-staged" className={summary.staged > 0 ? "text-ok" : undefined}>
                  {summary.staged}/{summary.total}
                </TableCell>
                <TableCell data-testid="device-summary-at-locker">{summary.atLocker}/{summary.total}</TableCell>
                <TableCell data-testid="device-summary-installed" className="lg:pr-4">{summary.installed}/{summary.total}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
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