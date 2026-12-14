import { Badge } from "@/components/ui/badge";
import { X } from "lucide-react";
import type { Label } from "@shared/schema/protrack";

interface LabelBadgeProps {
  label: Label;
  onRemove?: () => void;
  size?: "sm" | "default";
  className?: string;
}

export function LabelBadge({ label, onRemove, size = "default", className = "" }: LabelBadgeProps) {
  return (
    <Badge
      className={`${size === "sm" ? "h-6 rounded-md px-1.5 py-0 text-xs font-medium" : ""} ${className}`}
      style={{ 
        backgroundColor: `${label.color}20`, 
        color: label.color,
        borderColor: `${label.color}40`,
      }}
      data-testid={`badge-label-${label.id}`}
    >
      <span className="truncate max-w-[100px]">{label.name}</span>
      {onRemove && (
        <button
          onClick={(e) => {
            e.stopPropagation();
            onRemove();
          }}
          className="ml-1 rounded-full hover:bg-black/10 dark:hover:bg-white/10 p-0.5"
          data-testid={`button-remove-label-${label.id}`}
        >
          <X className="h-3 w-3" />
        </button>
      )}
    </Badge>
  );
}
