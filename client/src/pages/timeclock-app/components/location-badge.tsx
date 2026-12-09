import { Badge } from "@/pages/timeclock-app/components/ui/badge";
import { Building2, Laptop, HardHat, Wrench, Car, Users } from "lucide-react";
import { cn, getLocationLabel } from "@/pages/timeclock-app/lib/utils";
import type { LocationType } from "@shared/schema/timeclock";

interface LocationBadgeProps {
  type: LocationType | string;
  projectName?: string;
  className?: string;
  size?: "sm" | "default";
}

const locationConfig: Record<string, { 
  icon: typeof Building2; 
  variant: "default" | "secondary" | "outline";
  className: string;
}> = {
  warehouse: {
    icon: Building2,
    variant: "secondary",
    className: "bg-muted text-muted-foreground",
  },
  remote: {
    icon: Laptop,
    variant: "secondary",
    className: "bg-chart-2/15 text-chart-2 dark:bg-chart-2/25",
  },
  "on-site": {
    icon: HardHat,
    variant: "secondary",
    className: "bg-chart-4/15 text-chart-4 dark:bg-chart-4/25",
  },
  "service-call": {
    icon: Wrench,
    variant: "secondary",
    className: "bg-chart-5/15 text-chart-5 dark:bg-chart-5/25",
  },
  consultation: {
    icon: Users,
    variant: "secondary",
    className: "bg-chart-1/15 text-chart-1 dark:bg-chart-1/25",
  },
  drive: {
    icon: Car,
    variant: "secondary",
    className: "bg-chart-3/15 text-chart-3 dark:bg-chart-3/25",
  },
};

export function LocationBadge({ type, projectName, className, size = "default" }: LocationBadgeProps) {
  const config = locationConfig[type] || locationConfig.warehouse;
  const Icon = config.icon;
  
  return (
    <Badge 
      variant={config.variant}
      className={cn(
        "gap-1 font-medium border-0",
        config.className,
        size === "sm" && "text-xs px-2 py-0.5",
        className
      )}
      data-testid={`badge-location-${type}`}
    >
      <Icon className={cn("shrink-0", size === "sm" ? "h-3 w-3" : "h-3.5 w-3.5")} />
      <span>{getLocationLabel(type)}</span>
      {projectName && (
        <span className="opacity-75">— {projectName}</span>
      )}
    </Badge>
  );
}
