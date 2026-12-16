import * as React from "react";
import { Link } from "wouter";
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
  inProjectFolder?: boolean;
};

export function ReservationDetails({ item, inProjectFolder }: ReservedItemRowProps) {
  const project = item.reservedProjectName || "Project";
  const origin = item.reservedLocationLabel || item.reservedOriginLocationName;
  return (
    <div className="flex flex-wrap items-baseline gap-x-2 text-xs leading-4 text-muted-foreground [overflow-wrap:anywhere]">
      {!inProjectFolder && (item.reservedLink ? (
        <Link
          href={item.reservedLink}
          className="inline-flex min-h-8 items-center font-medium text-primary hover:underline"
          data-interactive="true"
          onClick={(event) => event.stopPropagation()}
        >
          Reserved for {project}
        </Link>
      ) : <span className="font-medium">Reserved for {project}</span>)}
      {!inProjectFolder && <span>Not available</span>}
      {item.reservedStatus === "under_review_origin_unknown" ? (
        <span className="font-medium text-amber-800 dark:text-amber-200">
          {inProjectFolder ? "Location unconfirmed" : "Location unconfirmed · Under review: origin unknown"}
        </span>
      ) : origin ? <span>{origin === "Location unconfirmed" ? origin : "From " + origin}</span> : null}
    </div>
  );
}

export function ReservedItemRow({ item, className, compact = false, inProjectFolder }: ReservedItemRowProps) {
  const quantity = item.reservedQuantity ?? item.quantity ?? 0;
  return (
    <div
      className={cn("flex min-w-0 items-center gap-2 rounded-lg px-3", compact ? "py-1.5" : "py-2", className)}
      data-testid={`row-reserved-item-${item.id}`}
    >
      <div className="min-w-0 flex-1">
        <p className="text-sm font-medium [overflow-wrap:anywhere]">{item.name}</p>
        <ReservationDetails item={item} inProjectFolder={inProjectFolder} />
      </div>
      <span className="shrink-0 text-sm font-semibold tabular-nums" aria-label={`Quantity ${quantity}`}>
        {quantity}
      </span>
    </div>
  );
}
