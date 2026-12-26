import type { StatusTone } from "@/components/ds/status-badge";
import type { PackageStatus } from "@shared/schema/protrack";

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

export function getStatusTone(status: PackageStatus): StatusTone {
  return statusConfig[status]?.tone ?? 'neutral';
}

export function getStatusLabel(status: PackageStatus): string {
  return statusConfig[status]?.label || "Unknown";
}
