import { type StatusTone, toneClasses } from "@/components/ds/status-badge";
import type { PackageStatus } from "@shared/schema/protrack";

interface StatusBadgeProps {
  status: PackageStatus;
  size?: "default" | "sm";
  className?: string;
}

/**
 * A package's status as a small, quiet badge in the design-system tones (docs/design-system/component-Badge.md):
 * neutral for not started or put away, info (blue) while moving, warn (amber) when it arrives today, ok (green) once it
 * is here, danger (red) for a problem.
 */
const statusConfig: Record<string, { label: string; tone: StatusTone }> = {
  pending: { label: "Pending", tone: "neutral" },
  in_transit: { label: "In Transit", tone: "info" },
  out_for_delivery: { label: "Out for Delivery", tone: "warn" },
  delivered: { label: "Delivered", tone: "ok" },
  picked_up: { label: "Picked Up", tone: "ok" },
  processed: { label: "Processed", tone: "neutral" },
  canceled: { label: "Canceled", tone: "neutral" },
  exception: { label: "Exception", tone: "danger" },
  unknown: { label: "Unknown", tone: "neutral" },
};

export function StatusBadge({ status, size = "default", className = "" }: StatusBadgeProps) {
  const config = statusConfig[status] || statusConfig.unknown;
  const sizeClasses = size === "sm" ? "h-5 px-1.5 text-xs" : "h-6 px-2 text-xs";

  return (
    <span
      data-tone={config.tone}
      className={`inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-[6px] font-medium leading-none ${toneClasses[config.tone]} ${sizeClasses} ${className}`}
    >
      <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-current" />
      {config.label}
    </span>
  );
}

export function getStatusLabel(status: PackageStatus): string {
  return statusConfig[status]?.label || "Unknown";
}
