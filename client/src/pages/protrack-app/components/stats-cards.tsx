import { ChoiceItems } from "@/components/ui/choice-items";
import { Button } from "@/components/ui/button";
import { peerRow } from "@/components/ui/peer-row";
import type { PackageStatus } from "@shared/schema/protrack";

interface StatsCardsProps {
  mobileSummary?: React.ReactNode;
  totalPackages: number;
  pending: number;
  shipped: number;
  outForDelivery: number;
  deliveredToday: number;
  activeFilter: PackageStatus | "all";
  onFilterChange: (status: PackageStatus | "all") => void;
}

/**
 * Keep equal tiles and centered count/label pairs. Shorten only the stacked
 * caption. The filter and its accessible name retain the carrier status.
 */
export function StatsCards({
  mobileSummary,
  totalPackages,
  pending,
  shipped,
  outForDelivery,
  deliveredToday,
  activeFilter,
  onFilterChange
}: StatsCardsProps) {
  const stats = [
    { key: "total-packages", label: "Total", value: totalPackages, dot: "bg-ink-muted", filterValue: "all" as const },
    { key: "pending", label: "Pending", value: pending, dot: "bg-ink-muted/60", filterValue: "pending" as PackageStatus },
    { key: "in-transit", label: "In transit", value: shipped, dot: "bg-brand", filterValue: "in_transit" as PackageStatus },
    { key: "out-for-delivery", label: "Out for delivery", short: "On truck", value: outForDelivery, dot: "bg-warn", filterValue: "out_for_delivery" as PackageStatus },
    { key: "delivered", label: "Delivered", value: deliveredToday, dot: "bg-ok", filterValue: "delivered" as PackageStatus },
  ];

  return (
    <div className={`${peerRow("columns")} pt-choices w-full min-w-0 grid-cols-5 gap-1 @max-xs:gap-0.5 @max-2xs:grid-cols-3 @4xl:max-w-3xl @4xl:flex-1`} role="group" aria-label="Package counts">
      <ChoiceItems detail={mobileSummary} allIndex={stats.findIndex(s => s.filterValue === "all")}>
        {stats.map((stat) => {
          const isActive = activeFilter === stat.filterValue;
          return (
            <Button
              key={stat.key}
              surface="count-filter"
              type="button"
              aria-label={`${stat.label} ${stat.value}`}
              aria-pressed={isActive}
              onClick={() => onFilterChange(stat.filterValue)}
              data-testid={`stat-card-${stat.filterValue}`}
            >
              {stat.filterValue !== "all" && <span aria-hidden className={`hidden size-1.5 shrink-0 rounded-full @5xl:inline-block ${stat.dot}`} />}
              <span className={`text-row font-semibold tabular-nums leading-4 @2xl:text-small ${isActive ? "text-brand-ink" : "text-ink"}`} data-choice-count="" data-testid={`stat-${stat.key}`}>
                {stat.value}
              </span>
              <span className="min-w-0 text-label leading-3.5 text-balance @max-xs:tracking-tight @5xl:text-small">
                {stat.short ? (
                  <>
                    <span className="@2xl:hidden">{stat.short}</span>
                    <span className="hidden @2xl:inline">{stat.label}</span>
                  </>
                ) : stat.label}
              </span>
            </Button>
          );
        })}
      </ChoiceItems>
    </div>
  );
}
