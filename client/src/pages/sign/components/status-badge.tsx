import type { StatusBadgeProps, StatusTone } from "@/components/ds/status-badge";

const tones: Record<string, StatusTone> = {
  Sent: "info",
  Viewed: "info",
  "Partially Signed": "warn",
  Completed: "ok",
  Signed: "ok",
  Declined: "danger",
};

export function documentStatus(status?: string | null, portalManaged?: boolean): StatusBadgeProps {
  const value = status || "Pending";
  return {
    testId: `status-${value}`,
    tone: tones[value] ?? "neutral",
    className: value === "Voided" || value === "Expired" ? "line-through decoration-1" : undefined,
    children: portalManaged && value === "Sent" ? "Awaiting signature" : value,
  };
}
