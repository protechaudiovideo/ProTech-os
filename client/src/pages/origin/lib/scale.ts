// One load scale on screen and in the PDF (decision D-13): the calculator's own cutoffs.
import { loadStatus, LOAD_STATUS_LABEL, type LoadStatus } from "@shared/origin/status";

export { loadStatus, LOAD_STATUS_LABEL };

/** Colour per status: red risk, orange high / above target, green optimal, blue oversized (the gauge's colours). */
export const LOAD_COLOR: Record<LoadStatus, string> = {
  risk: "hsl(var(--o-red))",
  high: "hsl(var(--o-orange))",
  aboveTarget: "hsl(var(--o-orange))",
  optimal: "hsl(var(--o-green))",
  oversized: "hsl(var(--primary))",
};

export function loadColor(percent: number): string {
  return LOAD_COLOR[loadStatus(percent)];
}
