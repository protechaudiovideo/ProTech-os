import { LayoutRow } from '@/components/ui/layout-stack';
import { Check } from "lucide-react";
import type { PackageStatus } from "@shared/schema/protrack";

interface ProgressTrackerProps {
  status: PackageStatus;
  compact?: boolean;
}

const stages = [
  { id: "pending", label: "Ordered" },
  { id: "in_transit", label: "In Transit" },
  { id: "out_for_delivery", label: "Out for Delivery" },
  { id: "delivered", label: "Delivered" },
];

const statusToStep: Record<string, number> = {
  pending: 0,
  in_transit: 1,
  out_for_delivery: 2,
  delivered: 3,
  exception: -1,
  unknown: -1,
};

export function ProgressTracker({ status, compact = false }: ProgressTrackerProps) {
  const currentStep = statusToStep[status] ?? -1;
  const isException = status === "exception";

  if (compact) {
    return (
      <LayoutRow space="tight" wrap={false}>
        {stages.map((stage, index) => {
          const isCompleted = currentStep >= index;
          const isCurrent = currentStep === index;
          
          return (
            <div key={stage.id} className="flex items-center">
              <div
                className={`h-1 w-4 rounded-full transition-colors ${
                  isException
                    ? "bg-red-400"
                    : isCompleted
                    ? "bg-primary"
                    : "bg-muted"
                }`}
                aria-label={stage.label}
              />
              {index < stages.length - 1 && (
                <div className="w-0.5" />
              )}
            </div>
          );
        })}
      </LayoutRow>
    );
  }

  return (
    <div className="w-full" role="progressbar" aria-valuenow={currentStep + 1} aria-valuemax={stages.length}>
      <div className="grid grid-cols-4 relative">
        <div className="absolute top-3 left-[12.5%] right-[12.5%] h-0.5 bg-muted z-0" />
        <div 
          className={`absolute top-3 left-[12.5%] h-0.5 z-0 transition-all duration-500 ${
            isException ? "bg-red-400" : "bg-primary"
          }`}
          style={{ 
            width: currentStep >= 0 
              ? `${(currentStep / (stages.length - 1)) * 75}%` 
              : "0%" 
          }}
        />
        
        {stages.map((stage, index) => {
          const isCompleted = currentStep > index;
          const isCurrent = currentStep === index;
          
          return (
            <div key={stage.id} className="flex flex-col items-center z-10">
              <div
                className={`h-6 w-6 rounded-full flex items-center justify-center text-xs font-medium transition-all ${
                  isException && isCurrent
                    ? "bg-red-500 text-white"
                    : isCompleted
                    ? "bg-primary text-primary-foreground"
                    : isCurrent
                    ? "bg-primary text-primary-foreground ring-4 ring-primary/20"
                    : "bg-muted text-muted-foreground"
                }`}
              >
                {isCompleted ? (
                  <Check className="h-3 w-3" />
                ) : (
                  index + 1
                )}
              </div>
              <span 
                className={`mt-2 text-xs text-center max-w-[80px] ${
                  isCurrent ? "font-medium text-foreground" : "text-muted-foreground"
                }`}
              >
                {stage.label}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}
