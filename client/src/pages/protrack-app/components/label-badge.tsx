import { Button } from '@/components/ui/button';
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import { X } from "lucide-react";
import type { Label } from "@shared/schema/protrack";

interface LabelBadgeProps {
  label: Pick<Label, "name" | "color"> & Partial<Pick<Label, "id">>;
  onRemove?: () => void;
  size?: "sm" | "default";
  className?: string;
}

export function LabelBadge({ label, onRemove, size = "default", className = "" }: LabelBadgeProps) {
  return (
    <Badge
      className={cn(size === "sm" && "h-6 px-1.5 py-0", !label.id && "min-w-0 shrink", className)}
      title={label.name}
      style={{
        backgroundColor: `${label.color}20`,
        color: `color-mix(in srgb, ${label.color} 35%, hsl(var(--ink)))`,
        borderColor: `${label.color}40`,
      }}
      data-testid={label.id ? `badge-label-${label.id}` : undefined}
    >
      <span className={cn("truncate", label.id && "max-w-[100px]")}>{label.name}</span>
      {onRemove && (
        <Button surface="remove"
          type="button"
          aria-label={`Remove ${label.name} label`}
          onClick={(e) => {
            e.stopPropagation();
            onRemove();
          }}
          className="-mx-2 size-control-compact hover:bg-black/10 dark:hover:bg-white/10"
          data-testid={`button-remove-label-${label.id}`}
        >
          <X className="h-3 w-3" />
        </Button>
      )}
    </Badge>
  );
}

const colorNames: Record<string, string> = {
  "#ef4444": "Red", "#f97316": "Orange", "#f59e0b": "Amber", "#eab308": "Yellow",
  "#84cc16": "Lime", "#22c55e": "Green", "#14b8a6": "Teal", "#06b6d4": "Cyan",
  "#3b82f6": "Blue", "#6366f1": "Indigo", "#8b5cf6": "Violet", "#a855f7": "Purple",
  "#d946ef": "Fuchsia", "#ec4899": "Pink", "#f43f5e": "Rose", "#6b7280": "Gray",
};

interface LabelColorsProps {
  colors: readonly string[];
  value: string;
  onChange: (color: string) => void;
  compact?: boolean;
}

export function LabelColors({ colors, value, onChange, compact }: LabelColorsProps) {
  return (
    <div role="group" aria-label="Label color" className={cn("flex flex-wrap", compact ? "gap-1" : "gap-1.5")}>
      {colors.map((color) => (
        <Button surface="swatch"
          key={color}
          type="button"
          aria-label={colorNames[color] ?? color}
          aria-pressed={color === value}
          data-testid={`button-color-${color.slice(1)}`}
          className={cn(
            "shrink-0 rounded-full focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand",
            compact ? "size-5" : "size-8",
            color === value && "ring-2 ring-foreground ring-offset-1 ring-offset-background",
          )}
          style={{ backgroundColor: color }}
          onClick={() => onChange(color)}
        />
      ))}
    </div>
  );
}
