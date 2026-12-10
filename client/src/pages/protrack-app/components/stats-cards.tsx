import { Card, CardContent } from "@/pages/protrack-app/components/ui/card";
import { Package, Truck, CheckCircle2, Clock, MapPin } from "lucide-react";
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

export function StatsCards({ 
  totalPackages, 
  pending, 
  shipped, 
  outForDelivery, 
  deliveredToday,
  activeFilter,
  onFilterChange 
}: StatsCardsProps) {
  const stats = [
    {
      label: "Total Packages",
      value: totalPackages,
      icon: Package,
      iconClass: "text-primary",
      bgClass: "bg-primary/10",
      filterValue: "all" as const,
    },
    {
      label: "Pending",
      value: pending,
      icon: Clock,
      iconClass: "text-gray-500 dark:text-gray-400",
      bgClass: "bg-gray-100 dark:bg-gray-800/50",
      filterValue: "pending" as PackageStatus,
    },
    {
      label: "In Transit",
      value: shipped,
      icon: Truck,
      iconClass: "text-blue-600 dark:text-blue-400",
      bgClass: "bg-blue-100 dark:bg-blue-900/30",
      filterValue: "in_transit" as PackageStatus,
    },
    {
      label: "Out for Delivery",
      value: outForDelivery,
      icon: MapPin,
      iconClass: "text-orange-600 dark:text-orange-400",
      bgClass: "bg-orange-100 dark:bg-orange-900/30",
      filterValue: "out_for_delivery" as PackageStatus,
    },
    {
      label: "Delivered",
      value: deliveredToday,
      icon: CheckCircle2,
      iconClass: "text-green-600 dark:text-green-400",
      bgClass: "bg-green-100 dark:bg-green-900/30",
      filterValue: "delivered" as PackageStatus,
    },
  ];

  return (
    <div className="grid grid-cols-5 gap-2 sm:gap-3">
      {stats.map((stat) => {
        const Icon = stat.icon;
        const isActive = activeFilter === stat.filterValue;
        const isClickable = !!onFilterChange;
        
        return (
          <Card 
            key={stat.label} 
            className={`overflow-visible transition-all ${isClickable ? 'cursor-pointer sm:cursor-default hover-elevate sm:hover:shadow-none' : ''} ${isActive ? 'ring-2 ring-primary ring-offset-2 sm:ring-0 sm:ring-offset-0' : ''}`}
            role={isClickable ? "button" : undefined}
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
            <CardContent className="p-2 sm:p-4 flex flex-col sm:flex-row items-center gap-1 sm:gap-4">
              <div className={`h-6 w-6 sm:h-12 sm:w-12 rounded-md ${stat.bgClass} flex items-center justify-center flex-shrink-0`}>
                <Icon className={`h-3 w-3 sm:h-6 sm:w-6 ${stat.iconClass}`} />
              </div>
              <div className="text-center sm:text-left">
                <p className="text-sm sm:text-2xl font-heading font-bold" data-testid={`stat-${stat.label.toLowerCase().replace(/\s+/g, '-')}`}>
                  {stat.value}
                </p>
                <p className="text-[10px] sm:text-sm text-muted-foreground leading-tight">{stat.label}</p>
              </div>
            </CardContent>
          </Card>
        );
      })}
    </div>
  );
}
