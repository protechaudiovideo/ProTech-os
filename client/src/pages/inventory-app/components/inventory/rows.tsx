// Inventory's list rows on the design system (D-45, docs/design-system/component-ListRow.md): folders and items are
// plain ListRows that open their own screen; quantities are Figures with at most one Low/Out badge; nothing in a row
// is edited in place. In select mode an item row becomes a checkbox row (tap to pick it for the bottom action bar).
import type { CSSProperties, ReactNode } from "react";
import { Check, Lock, Truck } from "lucide-react";
import { Figure, ListRow } from "@/components/ds/list";
import { StatusBadge, toneClasses } from "@/components/ds/status-badge";
import { cn } from "@/lib/utils";
import type { Folder, Item } from "@shared/schema/inventory";
import type { ReservationFields } from "@shared/inventory/reserved-items";
import { getFolderIcon } from "@/pages/inventory-app/components/inventory/add-folder-modal";
import { STATUS_LABEL, STATUS_TONE, STOCK_BADGE, amountText, stockLevel, tracksQuantity } from "@/pages/inventory-app/lib/stock";

/**
 * A folder's lead icon, tinted with the folder's own colour (a colour people pick, stored on the folder). With no
 * colour it uses the brand tint. Not a ds tone: ListRow's `lead` slot takes it.
 */
export function FolderLead({ icon, color, className }: { icon?: string | null; color?: string | null; className?: string }) {
  const Icon = getFolderIcon(icon ?? "folder");
  const style: CSSProperties | undefined = color ? { color, backgroundColor: `color-mix(in srgb, ${color} 16%, transparent)` } : undefined;
  return (
    <span aria-hidden className={cn("flex size-9 shrink-0 items-center justify-center rounded-xl", !color && toneClasses.info, className)} style={style} data-folder-color={color ?? undefined}>
      <Icon className="size-[18px]" />
    </span>
  );
}

/** The select-mode lead: a round check that fills when the row is picked. */
export function CheckLead({ checked }: { checked: boolean }) {
  return (
    <span
      aria-hidden
      className={cn(
        "flex size-6 shrink-0 items-center justify-center rounded-full border-2",
        checked ? "border-brand bg-brand text-on-brand" : "border-control-border bg-surface",
      )}
    >
      {checked && <Check className="size-4" strokeWidth={3} />}
    </span>
  );
}

export function FolderRow({ folder, meta, href, testId }: { folder: Folder; meta?: ReactNode; href: string; testId?: string }) {
  return (
    <ListRow
      lead={<FolderLead icon={folder.icon} color={folder.iconColor} />}
      title={<span data-testid={`text-folder-card-name-${folder.id}`}>{folder.name}</span>}
      meta={meta}
      href={href}
      testId={testId ?? `row-folder-${folder.id}`}
    />
  );
}

type RowItem = Item & Partial<ReservationFields>;

/** The end of an item row: the amount as a Figure, then one badge (Out, Low, the sundry status, or Ordered). */
export function ItemEnd({ item }: { item: RowItem }) {
  const level = stockLevel(item);
  const statusOnly = item.category === "consumable" && !tracksQuantity(item);
  return (
    <span className="flex items-center gap-2">
      {statusOnly && item.consumableStatus ? (
        <StatusBadge tone={STATUS_TONE[item.consumableStatus]} testId={`badge-status-${item.id}`}>{STATUS_LABEL[item.consumableStatus]}</StatusBadge>
      ) : (
        <>
          <Figure className={cn(level === "out" && "text-danger")}><span data-testid={`text-qty-${item.id}`}>{amountText(item)}</span></Figure>
          {level ? (
            <StatusBadge tone={STOCK_BADGE[level].tone} testId={`badge-stock-${item.id}`}>{STOCK_BADGE[level].label}</StatusBadge>
          ) : item.isOrdered ? (
            <StatusBadge tone="info" testId={`badge-ordered-${item.id}`}>Ordered</StatusBadge>
          ) : null}
        </>
      )}
    </span>
  );
}

export interface ItemRowProps {
  item: RowItem;
  /** One muted line: location, part or model, group. */
  meta?: ReactNode;
  href: string;
  selectMode?: boolean;
  selected?: boolean;
  onToggle?: (id: string) => void;
  highlighted?: boolean;
}

/** An item: name, one meta line, amount and badge, chevron. In select mode, a checkbox row that picks it. */
export function ItemRow({ item, meta, href, selectMode, selected = false, onToggle, highlighted }: ItemRowProps) {
  const title = (
    <span className="flex min-w-0 items-center gap-1.5">
      {item.isOrdered && !selectMode && <Truck aria-label="Ordered" className="size-4 shrink-0 text-brand-ink" />}
      <span className="truncate" data-testid={`text-name-${item.id}`}>{item.name}</span>
    </span>
  );
  if (selectMode) {
    return (
      <ListRow
        lead={<CheckLead checked={selected} />}
        title={title}
        meta={meta}
        end={<ItemEnd item={item} />}
        onClick={() => onToggle?.(item.id)}
        selected={selected}
        chevron={false}
        testId={`row-item-${item.id}`}
      />
    );
  }
  return (
    <ListRow
      title={title}
      meta={meta}
      end={<ItemEnd item={item} />}
      href={href}
      className={cn(highlighted && "bg-brand-soft")}
      testId={`row-item-${item.id}`}
    />
  );
}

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

/**
 * Stock reserved for a project (INV-039, INV-085): shown so people know it exists, never counted as available.
 * The row opens the project when there is a link. The meta line says why it can't be used and where it came from;
 * an unknown origin is "Under review: origin unknown · Location unconfirmed", never a guessed location.
 */
export function ReservedItemRow({ item }: { item: ReservedItemDisplay }) {
  const quantity = item.reservedQuantity ?? item.quantity ?? 0;
  const origin = item.reservedLocationLabel || item.reservedOriginLocationName;
  const unknown = item.reservedStatus === "under_review_origin_unknown";
  const meta = [
    `Reserved for ${item.reservedProjectName || "Project"}`,
    "Not available",
    unknown ? "Under review: origin unknown" : null,
    unknown ? "Location unconfirmed" : origin,
  ].filter(Boolean).join(" · ");
  return (
    <ListRow
      icon={Lock}
      tone={unknown ? "warn" : "info"}
      title={item.name}
      meta={meta}
      end={<Figure muted><span aria-label={`Quantity ${quantity}`}>{quantity}</span></Figure>}
      href={item.reservedLink ?? undefined}
      testId={`row-reserved-item-${item.id}`}
    />
  );
}
