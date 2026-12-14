import * as React from "react";
import { Link } from "wouter";
import { Star } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { toneClasses } from "@/components/ds";
import { cn } from "@/pages/inventory-app/lib/utils";

export type ReservedItemDisplay = {
  id: string;
  name: string;
  quantity?: number | null;
  reservedQuantity?: number | null;
  reservedProjectName?: string | null;
  reservedLink?: string | null;
  reservedStatus?: "reserved" | "under_review_origin_unknown" | null;
  reservedOriginLocationId?: string | null;
  reservedOriginLocationName?: string | null;
  reservedLocationLabel?: string | null;
};

type ReservedItemRowProps = {
  item: ReservedItemDisplay;
  className?: string;
  compact?: boolean;
};

export function ReservedItemRow({ item, className, compact = false }: ReservedItemRowProps) {
  const quantity = item.reservedQuantity ?? item.quantity;
  const projectName = item.reservedProjectName || "Project";
  const originLocation = item.reservedLocationLabel || item.reservedOriginLocationName;
  const originUnknown = item.reservedStatus === "under_review_origin_unknown";

  return (
    <div
      className={cn(
        "flex min-w-0 items-center gap-2 rounded-lg px-3",
        compact ? "min-h-9 py-1.5" : "min-h-11 py-1.5",
        className
      )}
      data-testid={`row-reserved-item-${item.id}`}
    >
      <Star className="h-3.5 w-3.5 shrink-0 fill-amber-500/15 text-amber-600 dark:text-amber-400" aria-hidden="true" />
      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
          <span className="line-clamp-2 break-words text-sm font-medium">{item.name}</span>
          {item.reservedLink ? (
            <Link
              href={item.reservedLink}
              className="inline-flex max-w-full items-center"
              data-interactive="true"
              onClick={(event) => event.stopPropagation()}
            >
              <Badge variant="outline" className={`max-w-full gap-1 rounded-md border-0 px-2 py-0 text-xs font-medium shadow-none ${toneClasses.warn}`}>
                <span className="truncate">Reserved for {projectName}</span>
              </Badge>
            </Link>
          ) : (
            <Badge variant="outline" className={`max-w-full gap-1 rounded-md border-0 px-2 py-0 text-xs font-medium shadow-none ${toneClasses.warn}`}>
              <span className="truncate">Reserved for {projectName}</span>
            </Badge>
          )}
        </div>
        <div className="mt-0.5 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
          <span>Not available</span>
          {originUnknown ? (
            <>
              <span aria-hidden="true">·</span>
              <span className="font-medium text-amber-800 dark:text-amber-200">Under review: origin unknown</span>
              <Badge variant="outline" className="h-5 border-amber-600/30 px-1.5 text-[10px] font-normal text-amber-800 dark:text-amber-200">
                Location unconfirmed
              </Badge>
            </>
          ) : originLocation ? (
            <Badge variant="outline" className="h-5 max-w-full border-border/70 px-1.5 text-[10px] font-normal text-muted-foreground">
              <span className="truncate">{originLocation}</span>
            </Badge>
          ) : null}
        </div>
      </div>
      <span className="shrink-0 rounded-md bg-muted px-2 py-0.5 text-sm font-semibold tabular-nums text-foreground" aria-label={`Quantity ${quantity ?? 0}`}>
        {quantity ?? 0}
      </span>
    </div>
  );
}
