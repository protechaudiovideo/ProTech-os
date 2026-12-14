// A ProTrack label (TRK-050/051). Labels are made up by people, so they are neutral chips (docs/design-system/
// component-Badge.md: "Labels and tags people make up are neutral, not coloured"); the colour a person picked shows
// only as a small dot. `size="sm"` is the inline chip for a row's meta line.
import { X } from "lucide-react";
import { cn } from "@/lib/utils";
import type { Label } from "@shared/schema/protrack";

interface LabelBadgeProps {
  label: Pick<Label, "id" | "name" | "color">;
  onRemove?: () => void;
  size?: "sm" | "default";
  className?: string;
}

export function LabelBadge({ label, onRemove, size = "default", className }: LabelBadgeProps) {
  return (
    <span
      className={cn(
        "inline-flex max-w-full shrink-0 items-center gap-1 rounded-[6px] bg-surface-sunk text-ink-muted",
        size === "sm" ? "px-1.5 py-px text-[12px] leading-4" : "min-h-8 px-2.5 text-[13px] font-medium text-ink",
        className,
      )}
      data-testid={`badge-label-${label.id}`}
    >
      <span aria-hidden className="size-1.5 shrink-0 rounded-full" style={{ backgroundColor: label.color }} />
      <span className="truncate">{label.name}</span>
      {onRemove && (
        <button
          type="button"
          onClick={(e) => { e.stopPropagation(); onRemove(); }}
          className="-mr-1.5 inline-flex size-8 items-center justify-center rounded-[6px] text-ink-muted hover:bg-line hover:text-ink"
          aria-label={`Remove label ${label.name}`}
          data-tap="inline"
          data-testid={`button-remove-label-${label.id}`}
        >
          <X className="size-3.5" />
        </button>
      )}
    </span>
  );
}
