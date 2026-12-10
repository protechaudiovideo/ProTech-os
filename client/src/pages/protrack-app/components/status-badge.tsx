import { Badge } from "@/pages/protrack-app/components/ui/badge";
import { Clock, Truck, Package, CheckCircle2, AlertTriangle, HelpCircle, Archive, CheckCheck } from "lucide-react";
import type { PackageStatus } from "@shared/schema/protrack";

interface StatusBadgeProps {
  status: PackageStatus;
  size?: "default" | "sm";
  className?: string;
}

const statusConfig: Record<string, { 
  label: string; 
  variant: "default" | "secondary" | "destructive" | "outline";
  className: string;
  icon: typeof Clock;
}> = {
  pending: {
    label: "Pending",
    variant: "secondary",
    className: "bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300",
    icon: Clock,
  },
  in_transit: {
    label: "In Transit",
    variant: "default",
    className: "bg-blue-100 text-blue-700 dark:bg-blue-900 dark:text-blue-300",
    icon: Truck,
  },
  out_for_delivery: {
    label: "Out for Delivery",
    variant: "default",
    className: "bg-amber-100 text-amber-700 dark:bg-amber-900 dark:text-amber-300 animate-pulse",
    icon: Package,
  },
  delivered: {
    label: "Delivered",
    variant: "default",
    className: "bg-green-100 text-green-700 dark:bg-green-900 dark:text-green-300",
    icon: CheckCircle2,
  },
  picked_up: {
    label: "Picked Up",
    variant: "default",
    className: "bg-teal-100 text-teal-700 dark:bg-teal-900 dark:text-teal-300",
    icon: Archive,
  },
  processed: {
    label: "Processed",
    variant: "default",
    className: "bg-purple-100 text-purple-700 dark:bg-purple-900 dark:text-purple-300",
    icon: CheckCheck,
  },
  exception: {
    label: "Exception",
    variant: "destructive",
    className: "bg-red-100 text-red-700 dark:bg-red-900 dark:text-red-300",
    icon: AlertTriangle,
  },
  unknown: {
    label: "Unknown",
    variant: "outline",
    className: "bg-muted text-muted-foreground",
    icon: HelpCircle,
  },
};

export function StatusBadge({ status, size = "default", className = "" }: StatusBadgeProps) {
  const config = statusConfig[status] || statusConfig.unknown;
  const Icon = config.icon;
  const sizeClasses = size === "sm" ? "text-xs px-2 py-0.5" : "text-xs px-3 py-1";

  return (
    <Badge 
      variant="outline" 
      className={`${config.className} ${sizeClasses} gap-1 font-medium border-0 ${className}`}
    >
      <Icon className="h-3 w-3" />
      {config.label}
    </Badge>
  );
}

export function getStatusLabel(status: PackageStatus): string {
  return statusConfig[status]?.label || "Unknown";
}
