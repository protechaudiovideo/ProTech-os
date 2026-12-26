import { StatusBadge, type StatusTone } from "@/components/ds/status-badge";

const amplifierStates: Record<string, [StatusTone, string]> = {
  optimal: ["ok", "Optimal"],
  safe: ["info", "Safe"],
  aboveTarget: ["warn", "Above Target"],
  high: ["warn", "High"],
  oversized: ["warn", "Oversized"],
  warning: ["warn", "Warning"],
  risk: ["danger", "Risk"],
  incompatible: ["danger", "Incompatible"],
  error: ["danger", "Error"],
};

// The engineering calculation owns the state. The OS badge owns its appearance.
export function AmplifierStatus({ status, className }: { status: string; className?: string }) {
  const [tone, label] = Object.hasOwn(amplifierStates, status) ? amplifierStates[status] : ["neutral" as const, status];
  return <StatusBadge tone={tone} dot={false} className={className} testId="badge-status">{label}</StatusBadge>;
}
