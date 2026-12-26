import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { PackageStatus } from "@shared/schema/protrack";

interface StatsCardsProps {
  totalPackages: number;
  pending: number;
  shipped: number;
  outForDelivery: number;
  deliveredToday: number;
  activeFilter?: PackageStatus | "all";
  onFilterChange?: (status: PackageStatus | "all") => void;
}

/**
 * The counts above the list, as one slim row of small tappable chips (D-47: same filters, compact look). Each chip
 * filters the list to its status; the selected one is tinted. On phones put the counts above their labels so all five are visible.
 */
export function StatsCards({
  totalPackages,
  pending,
  shipped,
  outForDelivery,
  deliveredToday,
  activeFilter,
  onFilterChange
}: StatsCardsProps) {
  // `key` keeps the test ids the tiles had (stat-total-packages, stat-in-transit, ...).
  const stats = [
    { key: "total-packages", label: "Total", value: totalPackages, dot: "bg-ink-muted", filterValue: "all" as const },
    { key: "pending", label: "Pending", value: pending, dot: "bg-ink-muted/60", filterValue: "pending" as PackageStatus },
    { key: "in-transit", label: "In transit", value: shipped, dot: "bg-brand", filterValue: "in_transit" as PackageStatus },
    { key: "out-for-delivery", label: "Out for delivery", value: outForDelivery, dot: "bg-warn", filterValue: "out_for_delivery" as PackageStatus },
    { key: "delivered", label: "Delivered", value: deliveredToday, dot: "bg-ok", filterValue: "delivered" as PackageStatus },
  ];

  return (
    <div className="grid grid-cols-5 gap-1 sm:flex sm:flex-wrap sm:items-center" role="group" aria-label="Package counts">
      {stats.map((stat) => {
        const isActive = activeFilter === stat.filterValue;
        const className = cn(
          "flex min-h-11 min-w-0 flex-col items-center justify-center gap-0.5 rounded-lg px-0.5 py-1 text-center [overflow-wrap:anywhere] transition-colors",
          "sm:min-h-8 sm:flex-row sm:gap-1.5 sm:rounded-full sm:px-2.5",
          isActive ? "bg-brand-soft text-brand-ink" : "bg-surface-sunk text-ink-muted",
          onFilterChange && "hover:text-ink",
        );
        const testId = `stat-card-${stat.filterValue}`;
        const content = (
          <>
            {stat.filterValue !== "all" && <span aria-hidden className={`hidden size-1.5 shrink-0 rounded-full sm:inline-block ${stat.dot}`} />}
            <span className={`text-sm font-semibold tabular-nums sm:text-[13px] ${isActive ? "text-brand-ink" : "text-ink"}`} data-testid={`stat-${stat.key}`}>
              {stat.value}
            </span>
            <span className="text-xs leading-tight max-[350px]:text-[11px] sm:text-[13px]">{stat.label}</span>
          </>
        );
        return onFilterChange ? (
          <Button
            key={stat.key}
            surface="cell"
            type="button"
            className={className}
            aria-pressed={isActive}
            onClick={() => onFilterChange(stat.filterValue)}
            data-testid={testId}
          >
            {content}
          </Button>
        ) : (
          <div key={stat.key} className={className} data-testid={testId}>{content}</div>
        );
      })}
    </div>
  );
}
