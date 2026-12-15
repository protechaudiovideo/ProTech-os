import { useQuery } from "@tanstack/react-query";
import { Link } from "wouter";
import { ChevronDown, Package, Search } from "lucide-react";
import { EmptyState, ListGroup, ListRow, StatusBadge, type StatusTone } from "@/components/ds";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { getFolderIcon } from "@/pages/inventory-app/components/inventory/add-folder-modal";
import { ReservationShortcut } from "@/pages/inventory-app/components/reservations";
import { isProjectsLocation } from "@shared/inventory/reserved-items";
import type { Location, Item } from "@shared/schema/inventory";

interface LocationWithStats extends Location {
  folderCount: number;
  itemCount: number;
  lowStockCount: number;
}

interface ItemWithLocation extends Item {
  locationId: string | null;
  locationSlug: string | null;
  folderSlug: string | null;
}

export interface InventoryStats {
  locations: LocationWithStats[];
  recentItems: ItemWithLocation[];
  lowStockItems: ItemWithLocation[];
}

const consumableTones: Record<string, StatusTone> = {
  empty: "danger", low: "warn", ordered: "info", mid: "neutral", good: "ok", filled: "ok",
};

function count(value: number, noun: string) {
  return `${value?.toLocaleString() ?? "—"} ${noun}${value === 1 ? "" : "s"}`;
}

function LocationRow({ location }: { location: LocationWithStats }) {
  const Icon = getFolderIcon(location.type);
  return (
    <ListRow
      href={`/location/${encodeURIComponent(location.slug || location.id)}`}
      testId={`card-location-${location.id}`}
      className="gap-2.5 px-3 py-2"
      lead={
        <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-brand-soft text-brand-ink">
          <Icon aria-hidden className="size-[18px]" style={location.iconColor ? { color: location.iconColor } : undefined} />
        </span>
      }
      title={<span role="heading" aria-level={2}>{location.name}</span>}
      meta={`${count(location.folderCount, "folder")} · ${count(location.itemCount, "item")}`}
      end={location.lowStockCount > 0 && (
        <StatusBadge tone="warn" dot={false}>{location.lowStockCount} low</StatusBadge>
      )}
    />
  );
}

function StockRow({ item, location, recent = false }: {
  item: ItemWithLocation;
  location?: Location;
  recent?: boolean;
}) {
  const locationKey = item.locationSlug || location?.slug || item.locationId;
  const folderKey = item.folderSlug || item.folderId;
  const href = locationKey && folderKey
    ? `/location/${encodeURIComponent(locationKey)}/${encodeURIComponent(folderKey)}?highlight=${encodeURIComponent(item.id)}`
    : undefined;
  const quantity = item.category === "wire" && item.wireLengthFt != null
    ? `${Number(item.wireLengthFt).toLocaleString()} ft`
    : `Qty ${item.quantity ?? "—"}`;
  const status = item.category === "consumable" && item.consumableStatus;
  return (
    <ListRow
      href={href}
      testId={`card-${recent ? "recent" : "low-stock"}-${item.id}`}
      className="gap-2 px-3 py-2 [&_span.truncate]:whitespace-normal [&_span.truncate]:[overflow-wrap:anywhere]"
      title={<span className="line-clamp-2 text-sm">{item.name}</span>}
      meta={<>{location?.name ?? "Location unavailable"} · <span className="capitalize">{item.category === "consumable" ? "Sundries" : item.category}</span></>}
      end={
        <span className="flex flex-col items-end gap-0.5 text-sm font-medium tabular-nums text-ink">
          {quantity}
          {status && <StatusBadge tone={consumableTones[status]} dot={false} className="capitalize">{status}</StatusBadge>}
        </span>
      }
    />
  );
}

export default function HomePage() {
  const { data: stats, isLoading, isError, refetch, isRefetching } = useQuery<InventoryStats>({
    queryKey: ["/api/stats"],
  });
  const locations = stats?.locations?.filter(loc => !isProjectsLocation(loc.name)) ?? [];
  const projects = stats?.locations?.filter(loc => isProjectsLocation(loc.name)) ?? [];
  const byId = new Map(locations.map(loc => [loc.id, loc]));
  const projectIds = new Set(projects.map(loc => loc.id));
  const inStockLocation = (item: ItemWithLocation) => !projectIds.has(item.locationId ?? "");
  const lowStock = stats?.lowStockItems?.filter(inStockLocation) ?? [];
  const lowByLocation = new Map<string, number>();
  for (const item of lowStock) {
    if (item.locationId) lowByLocation.set(item.locationId, (lowByLocation.get(item.locationId) ?? 0) + 1);
  }
  const recent = stats?.recentItems?.filter(inStockLocation) ?? [];

  return (
    <div className="flex-1 md:overflow-y-auto md:pb-20 lg:pb-6">
      <div className="mx-auto w-full max-w-3xl space-y-3 px-4 pb-4 pt-3 lg:p-6">
        <div className="flex items-center gap-3">
          <h1 className="font-heading text-xl font-semibold tracking-tight">Locations</h1>
          <Link href="/" data-testid="nav-all-inventory"
            className="ml-auto inline-flex h-10 items-center gap-1.5 text-[13px] font-medium text-primary md:hidden">
            <Search aria-hidden className="size-4" /> All inventory
          </Link>
        </div>
        {isLoading && (
          <div role="status" className="space-y-2">
            <span className="sr-only">Loading inventory</span>
            {[1, 2, 3].map(i => <Skeleton key={i} className="h-14 rounded-xl" />)}
          </div>
        )}
        {isError && (
          <div role="alert" className="flex items-center justify-between gap-3 rounded-xl border border-line bg-surface px-3 py-2 text-sm">
            {stats ? "Couldn’t refresh inventory." : "Couldn’t load inventory."}
            <Button size="sm" variant="outline" onClick={() => refetch()} disabled={isRefetching}>Retry</Button>
          </div>
        )}
        {locations.length > 0 && (
          <ListGroup>
            {locations.map(loc => <LocationRow key={loc.id} location={{ ...loc, lowStockCount: lowByLocation.get(loc.id) ?? 0 }} />)}
          </ListGroup>
        )}
        {stats && locations.length === 0 && (
          <EmptyState icon={Package} title="No stock locations yet" description="Stock locations will appear here when your team adds them." />
        )}
        <ReservationShortcut />
        {lowStock.length > 0 && (
          <section>
            <div className="flex items-center justify-between gap-2 px-1">
              <h2 className="text-sm font-semibold">Low stock <span className="ml-1 text-ink-muted">{Math.min(5, lowStock.length)} shown</span></h2>
              <Link href="/low-stock" className="inline-flex min-h-11 items-center px-1 text-sm font-medium text-brand-ink">
                See all {lowStock.length}
              </Link>
            </div>
            <ListGroup>
              {lowStock.slice(0, 5).map(item => (
                <StockRow key={item.id} item={item} location={byId.get(item.locationId ?? "")} />
              ))}
            </ListGroup>
          </section>
        )}
        {recent.length > 0 && (
          <details className="group">
            <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-2 px-1 text-sm font-semibold [&::-webkit-details-marker]:hidden">
              Recently updated
              <ChevronDown aria-hidden className="size-4 text-ink-muted transition-transform group-open:rotate-180 motion-reduce:transition-none" />
            </summary>
            <ListGroup>
              {recent.map(item => (
                <StockRow key={item.id} item={item} location={byId.get(item.locationId ?? "")} recent />
              ))}
            </ListGroup>
          </details>
        )}
      </div>
    </div>
  );
}

export { HomePage as HomePageContent };
