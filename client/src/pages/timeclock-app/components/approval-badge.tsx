// Approval states as design-system badges (D-45): one colour per meaning, everywhere in Time Clock. Waiting for a
// decision is amber, approved (or recorded) is green, rejected is red; anything else is neutral.
import { StatusBadge, type StatusTone } from "@/components/ds";

const TONES: Record<string, { tone: StatusTone; label: string }> = {
  pending: { tone: "warn", label: "Pending" },
  approved: { tone: "ok", label: "Approved" },
  recorded: { tone: "ok", label: "Recorded" },
  rejected: { tone: "danger", label: "Rejected" },
  cancelled: { tone: "neutral", label: "Cancelled" },
};

export function ApprovalBadge({ status, testId }: { status: string; testId?: string }) {
  const known = TONES[status];
  const label = known?.label ?? (status.charAt(0).toUpperCase() + status.slice(1).replace(/_/g, " "));
  return <StatusBadge tone={known?.tone ?? "neutral"} testId={testId}>{label}</StatusBadge>;
}
