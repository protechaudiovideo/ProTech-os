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
 * filters the list to its status; the selected one is tinted. On a narrow phone the row scrolls sideways in one line.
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
    <div className="no-scrollbar -mx-4 flex items-center gap-1 overflow-x-auto px-4 sm:mx-0 sm:px-0" role="group" aria-label="Package counts">
      {stats.map((stat) => {
        const isActive = activeFilter === stat.filterValue;
        const isClickable = !!onFilterChange;

        return (
          <div
            key={stat.key}
            className={`inline-flex h-7 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 text-[13px] transition-colors ${
              isActive
                ? "bg-brand-soft text-brand-ink"
                : "bg-surface-sunk text-ink-muted"
            } ${isClickable ? "cursor-pointer hover:text-ink" : ""}`}
            role={isClickable ? "button" : undefined}
            aria-pressed={isClickable ? isActive : undefined}
            tabIndex={isClickable ? 0 : undefined}
            data-tap="inline"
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
            {stat.filterValue !== "all" && <span aria-hidden className={`size-1.5 shrink-0 rounded-full ${stat.dot}`} />}
            <span className={`font-semibold tabular-nums ${isActive ? "text-brand-ink" : "text-ink"}`} data-testid={`stat-${stat.key}`}>
              {stat.value}
            </span>
            <span>{stat.label}</span>
          </div>
        );
      })}
    </div>
  );
}
