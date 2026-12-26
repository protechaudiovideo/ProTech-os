import { Button } from '@/components/ui/button';
import { ChevronDown } from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { StatusBadge } from "@/components/ds/status-badge";
import { getStatusLabel, getStatusTone } from "@/pages/protrack-app/components/status-badge";
import type { PackageStatus } from "@shared/schema/protrack";

const ALL_STATUSES: PackageStatus[] = ['pending', 'in_transit', 'out_for_delivery', 'delivered', 'picked_up', 'processed', 'exception'];

interface StatusSelectorProps {
  packageName: string;
  currentStatus: PackageStatus;
  onStatusChange: (status: PackageStatus) => void;
  disabled?: boolean;
  className?: string;
  badgeClassName?: string;
}

export function StatusSelector({ packageName, currentStatus, onStatusChange, disabled, className = "", badgeClassName = "" }: StatusSelectorProps) {
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild disabled={disabled}>
        <Button surface="status"
          type="button"
          aria-label={`Change status for ${packageName}, ${getStatusLabel(currentStatus)}`}
          className={`-my-1 inline-flex h-8 items-center gap-0.5 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed ${className}`}
          data-testid="select-status"
          onClick={(e) => e.stopPropagation()}
          onMouseDown={(e) => e.stopPropagation()}
          onTouchStart={(e) => e.stopPropagation()}
          onPointerDown={(e) => e.stopPropagation()}
        >
          <StatusBadge tone={getStatusTone(currentStatus)} className={badgeClassName}>{getStatusLabel(currentStatus)}</StatusBadge>
          <ChevronDown aria-hidden className="h-3 w-3 opacity-50 flex-shrink-0" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        className="z-[200]"
        onClick={event => event.stopPropagation()}
        onMouseDown={event => event.stopPropagation()}
        onTouchStart={event => event.stopPropagation()}
      >
        <DropdownMenuRadioGroup value={currentStatus}>
          {ALL_STATUSES.map(status => (
            <DropdownMenuRadioItem
              key={status}
              value={status}
              textValue={getStatusLabel(status)}
              onSelect={() => onStatusChange(status)}
              data-testid={`option-status-${status}`}
            >
              <StatusBadge tone={getStatusTone(status)}>{getStatusLabel(status)}</StatusBadge>
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
