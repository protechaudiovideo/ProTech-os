import { useState } from "react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { StatusBadge } from "@/pages/protrack-app/components/status-badge";
import type { PackageStatus } from "@shared/schema/protrack";

const ALL_STATUSES: PackageStatus[] = ['pending', 'in_transit', 'out_for_delivery', 'delivered', 'picked_up', 'processed', 'exception'];

interface StatusSelectorProps {
  currentStatus: PackageStatus;
  onStatusChange: (status: PackageStatus) => void;
  disabled?: boolean;
  className?: string;
  badgeClassName?: string;
}

export function StatusSelector({ currentStatus, onStatusChange, disabled, className = "", badgeClassName = "" }: StatusSelectorProps) {
  const [open, setOpen] = useState(false);

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild disabled={disabled}>
        <button
          className={`inline-flex h-7 items-center gap-0.5 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed ${className}`}
          data-tap="inline"
          data-testid="select-status"
          onClick={(e) => e.stopPropagation()}
          onMouseDown={(e) => e.stopPropagation()}
          onTouchStart={(e) => e.stopPropagation()}
          onPointerDown={(e) => e.stopPropagation()}
        >
          <StatusBadge status={currentStatus} size="sm" className={badgeClassName} />
          <svg className="h-3 w-3 opacity-50 flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
          </svg>
        </button>
      </PopoverTrigger>
      <PopoverContent className="w-auto p-1 z-[200]" align="end">
        <div className="flex flex-col gap-1">
          {ALL_STATUSES.map((status) => (
            <button
              key={status}
              className={`flex items-center gap-2 px-2 py-1.5 rounded-md text-left hover:bg-accent ${currentStatus === status ? 'bg-accent' : ''}`}
              onClick={(e) => {
                e.stopPropagation();
                onStatusChange(status);
                setOpen(false);
              }}
              data-testid={`option-status-${status}`}
            >
              <StatusBadge status={status} size="sm" />
            </button>
          ))}
        </div>
      </PopoverContent>
    </Popover>
  );
}
