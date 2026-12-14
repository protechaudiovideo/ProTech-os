// One package in the list (D-45, docs/design-system/component-ListRow.md): lead icon tinted by status, the package's
// name over one meta line (carrier · tracking number · P.O., labels as small neutral chips), one status badge and a
// chevron. The whole row opens the package; nothing is edited in the row. In select mode the lead is a check circle
// and a tap selects. On desktop the row adds the ship-to, the expected or delivered day and the photo count as
// columns, and a delivered package has an inline Process button.
import { Camera, Check, CheckCheck, ChevronRight } from "lucide-react";
import { StatusBadge, toneClasses } from "@/components/ds";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { getCarrierLabel } from "@/pages/protrack-app/components/carrier-icon";
import { LabelBadge } from "@/pages/protrack-app/components/label-badge";
import { etaLabel, locationLabel, packageTitle, shortWhen, statusLook } from "@/pages/protrack-app/lib/package-status";
import type { PackageWithLabels } from "@shared/schema/protrack";

interface PackageRowProps {
  pkg: PackageWithLabels;
  selectMode: boolean;
  selected: boolean;
  onOpen: () => void;
  onToggle: () => void;
  /** Desktop: the inline Process button for a package that is here. */
  onProcess?: () => void;
}

export function PackageRow({ pkg, selectMode, selected, onOpen, onToggle, onProcess }: PackageRowProps) {
  const look = statusLook(pkg.status);
  const carrier = getCarrierLabel(pkg.carrier);
  const title = packageTitle(pkg, carrier);
  const labels = pkg.labels ?? [];
  const photos = pkg.photos?.length ?? 0;
  const when = pkg.status === "delivered" || pkg.status === "picked_up"
    ? (pkg.actualDelivery ? shortWhen(pkg.actualDelivery) : "Delivered")
    : pkg.status === "processed" ? (pkg.processedLocation ? locationLabel(pkg.processedLocation) : "Processed")
    : etaLabel(pkg.estimatedDelivery) ?? "No date yet";
  const here = pkg.status === "delivered" || pkg.status === "picked_up";

  return (
    <li className={cn("flex min-w-0 items-center", selected && "bg-brand-soft")}>
      <button
        type="button"
        onClick={selectMode ? onToggle : onOpen}
        role={selectMode ? "checkbox" : undefined}
        aria-checked={selectMode ? selected : undefined}
        aria-label={selectMode ? `Select ${title}` : undefined}
        className={cn(
          "flex min-h-11 w-full min-w-0 flex-1 items-center gap-3 px-4 py-3 text-left",
          "cursor-pointer hover:bg-surface-sunk/60 active:bg-surface-sunk focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-brand",
          selected && "hover:bg-brand-soft",
        )}
        data-testid={`list-row-package-${pkg.id}`}
        data-status={pkg.status}
      >
        {selectMode ? (
          <span aria-hidden className="flex size-9 shrink-0 items-center justify-center">
            <span className={cn("flex size-[22px] items-center justify-center rounded-full border-2", selected ? "border-brand bg-brand text-on-brand" : "border-control-border bg-surface")}>
              {selected && <Check className="size-3.5" strokeWidth={3} />}
            </span>
          </span>
        ) : (
          <span aria-hidden className={cn("flex size-9 shrink-0 items-center justify-center rounded-xl", toneClasses[look.tone])} data-tone={look.tone}>
            <look.icon className="size-[18px]" />
          </span>
        )}
        <span className="block min-w-0 flex-1">
          <span className="block truncate text-[15px] font-semibold leading-[22px] text-ink" data-testid={`text-package-name-${pkg.id}`}>{title}</span>
          {/* carrier · P.O. · tracking number: the client's name before the long number, so a phone shows it. */}
          <span className="flex min-w-0 items-center gap-1.5 text-small text-ink-muted">
            <span className="min-w-0 truncate">
              {pkg.status === "processed" && pkg.processedLocation ? `${locationLabel(pkg.processedLocation)} · ` : ""}
              {carrier}
              {pkg.poNumber ? <> · <span data-testid={`text-po-${pkg.id}`}>{pkg.poNumber}</span></> : null}
              {" · "}<span className="font-mono tabular-nums" data-testid={`text-tracking-${pkg.id}`}>{pkg.trackingNumber || "no number"}</span>
            </span>
            {/* Labels as a small neutral chip; phones leave them to the package's screen (the line is short there). */}
            {labels.length > 0 && <LabelBadge label={labels[0]!} size="sm" className="max-w-[140px] max-sm:hidden" />}
            {labels.length > 1 && <span className="shrink-0 text-[12px] max-sm:hidden">+{labels.length - 1}</span>}
          </span>
        </span>
        {/* Desktop columns. */}
        <span className="hidden w-32 shrink-0 truncate text-small text-ink-muted lg:block" title="Ship to">{pkg.deliveryLocation || "—"}</span>
        <span className="hidden w-28 shrink-0 truncate text-small text-ink-muted md:block" data-testid={`text-when-${pkg.id}`}>{when}</span>
        <span className="hidden w-10 shrink-0 items-center gap-1 text-small text-ink-muted md:flex" aria-label={`${photos} ${photos === 1 ? "photo" : "photos"}`} data-testid={`text-row-photos-${pkg.id}`}>
          {photos > 0 && <><Camera className="size-3.5" aria-hidden />{photos}</>}
        </span>
        <span className="flex shrink-0 max-[359px]:hidden md:w-36 md:justify-end"><StatusBadge tone={look.tone}>{look.label}</StatusBadge></span>
        {!selectMode && <ChevronRight aria-hidden className="size-4 shrink-0 text-ink-muted opacity-70" />}
      </button>
      {/* Desktop: a column for the inline Process button, kept on every row of the Active list so columns line up. */}
      {onProcess && (
        <div className="hidden w-[7.5rem] shrink-0 justify-end pr-3 md:flex">
          {here && !selectMode && (
            <Button size="sm" variant="secondary" onClick={onProcess} data-testid={`button-process-package-${pkg.id}`} aria-label={`Process ${title}`}>
              <CheckCheck />Process
            </Button>
          )}
        </div>
      )}
    </li>
  );
}

/** Rows while the list loads. */
export function PackageRowSkeleton() {
  return (
    <li className="flex items-center gap-3 px-4 py-3" aria-hidden>
      <span className="size-9 shrink-0 animate-pulse rounded-xl bg-surface-sunk" />
      <span className="flex-1 space-y-2">
        <span className="block h-4 w-2/3 animate-pulse rounded bg-surface-sunk" />
        <span className="block h-3 w-1/2 animate-pulse rounded bg-surface-sunk" />
      </span>
      <span className="h-5 w-16 animate-pulse rounded-[6px] bg-surface-sunk" />
    </li>
  );
}
