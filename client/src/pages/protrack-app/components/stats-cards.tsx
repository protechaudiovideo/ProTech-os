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
        const isClickable = !!onFilterChange;

        return (
          <div
            key={stat.key}
            className={`flex min-h-11 min-w-0 flex-col items-center justify-center gap-0.5 rounded-lg px-0.5 py-1 text-center text-xs leading-tight [overflow-wrap:anywhere] max-[350px]:text-[11px] transition-colors focus-visible:outline-2 focus-visible:outline-primary sm:min-h-8 sm:flex-row sm:gap-1.5 sm:rounded-full sm:px-2.5 sm:text-[13px] ${
              isActive
                ? "bg-brand-soft text-brand-ink"
                : "bg-surface-sunk text-ink-muted"
            } ${isClickable ? "cursor-pointer hover:text-ink" : ""}`}
            role={isClickable ? "button" : undefined}
            aria-pressed={isClickable ? isActive : undefined}
            tabIndex={isClickable ? 0 : undefined}
            onClick={() => {
              if (onFilterChange) {
                onFilterChange(stat.filterValue);
              }
            }}
            onKeyDown={(e) => {
              if (onFilterChange && (e.key === 'Enter' || e.key === ' ')) {
                e.preventDefault();
                onFilterChange(stat.filterValue);
              }
            }}
            data-testid={`stat-card-${stat.filterValue}`}
          >
            {stat.filterValue !== "all" && <span aria-hidden className={`hidden size-1.5 shrink-0 rounded-full sm:inline-block ${stat.dot}`} />}
            <span className={`text-sm font-semibold tabular-nums sm:text-[13px] ${isActive ? "text-brand-ink" : "text-ink"}`} data-testid={`stat-${stat.key}`}>
              {stat.value}
            </span>
            <span>{stat.label}</span>
          </div>
        );
      })}
    </div>
  );
}
