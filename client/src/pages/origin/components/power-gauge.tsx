import { cn } from "@/lib/utils";
import { LOAD_COLOR, LOAD_STATUS_LABEL, loadStatus } from "../lib/scale";

interface PowerGaugeProps {
  percent: number;
  className?: string;
}

export function PowerGauge({ percent, className }: PowerGaugeProps) {
  // D-13: the same scale as the engine and the PDF (the app's gauge said "Low" below 30%).
  const status = loadStatus(percent);
  const barColor = LOAD_COLOR[status];
  const label = LOAD_STATUS_LABEL[status];

  const visualPercent = Math.min(percent, 100);

  return (
    <div className={cn("w-full space-y-1.5", className)}>
      <div className="flex justify-between items-baseline">
        <span className="text-[11px] font-medium uppercase tracking-wider text-[hsl(var(--muted-foreground))]">Power Utilization</span>
        <span className="text-[13px] font-bold" style={{ color: barColor }} data-testid="text-power-utilization">
          {percent.toFixed(0)}% · {label}
        </span>
      </div>
      <div
        className="h-1.5 w-full rounded-full overflow-hidden"
        style={{ background: "hsl(var(--foreground)/0.06)" }}
      >
        <div
          className="h-full transition-all duration-700 ease-out rounded-full"
          style={{ width: `${visualPercent}%`, background: barColor }}
        />
      </div>
      {percent >= 90 && (
        <p className="text-[11px] text-[hsl(var(--o-red))]">
          Risk zone — consider upsizing amplifier
        </p>
      )}
    </div>
  );
}
