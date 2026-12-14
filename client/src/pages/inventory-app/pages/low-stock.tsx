// Low stock (D-45 redesign; INV-043 to INV-045). Everything the server's low-stock rule lists (sundries low or empty,
// devices and equipment at 0, wire at or under its low length; Projects and dismissed items left out), as rows grouped
// by location: the item, its folder and the restock suggestion, how far under its line it is, and an Out or Low badge.
// The three headline numbers filter the list. A row opens the item, where it can be restocked or dismissed.
// /low-stock/:locationSlug shows one location.
import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link, useParams } from "wouter";
import { CheckCircle2, ChevronLeft, ChevronRight, RefreshCw } from "lucide-react";
import { EmptyState, ListGroup, ListRow, PageHeader, StatusBadge } from "@/components/ds";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import type { Folder, Item, Location } from "@shared/schema/inventory";
import { STOCK_BADGE, restockSuggestion, shortfallText, stockLevel } from "@/pages/inventory-app/lib/stock";

type Row = Item & { folderName: string; location?: Location };
type Filter = "all" | "out" | "low";

export function LowStockView({ locationSlug }: { locationSlug?: string }) {
  const [filter, setFilter] = useState<Filter>("all");
  const { data: stats, isLoading, refetch, isRefetching } = useQuery<{ lowStockItems: Item[] }>({ queryKey: ["/api/stats"] });
  const { data: folders = [] } = useQuery<Folder[]>({ queryKey: ["/api/folders/all"] });
  const { data: locations = [] } = useQuery<Location[]>({ queryKey: ["/api/locations"] });

  const here = locationSlug ? locations.find((l) => l.slug === locationSlug || l.id === locationSlug) : undefined;
  const rows = useMemo<Row[]>(() => {
    const folderMap = new Map(folders.map((f) => [f.id, f]));
    const locMap = new Map(locations.map((l) => [l.id, l]));
    return (stats?.lowStockItems ?? []).map((item) => {
      const folder = folderMap.get(item.folderId);
      return { ...item, folderName: folder?.name ?? "Unknown folder", location: folder ? locMap.get(folder.locationId) : undefined };
    }).filter((r) => !locationSlug || r.location?.id === here?.id);
  }, [stats, folders, locations, locationSlug, here?.id]);

  // Out first, then low; sundries before units, as the page always sorted them.
  const sorted = useMemo(() => [...rows].sort((a, b) => {
    const rank = (r: Row) => (stockLevel(r) === "out" ? 0 : 1);
    return rank(a) - rank(b) || a.name.localeCompare(b.name);
  }), [rows]);
  const out = sorted.filter((r) => stockLevel(r) === "out");
  const low = sorted.filter((r) => stockLevel(r) !== "out");
  const shown = filter === "out" ? out : filter === "low" ? low : sorted;

  const groups = useMemo(() => {
    const byLoc = new Map<string, { location?: Location; items: Row[] }>();
    for (const r of shown) {
      const key = r.location?.id ?? "unknown";
      const g = byLoc.get(key) ?? { location: r.location, items: [] };
      g.items.push(r);
      byLoc.set(key, g);
    }
    return [...byLoc.values()].sort((a, b) => (a.location?.sortOrder ?? 99) - (b.location?.sortOrder ?? 99));
  }, [shown]);

  const title = here ? `${here.name}: low stock` : "Low stock";
  return (
    <div className="mx-auto w-full max-w-5xl" data-testid="page-low-stock">
      {locationSlug && (
        <Link href="/low-stock" className="-ml-1 mb-2 inline-flex min-h-11 items-center gap-0.5 text-[15px] font-semibold text-brand no-underline md:min-h-8" data-testid="button-back-low-stock">
          <ChevronLeft className="size-5" />Low stock
        </Link>
      )}
      <PageHeader
        title={title}
        description={isLoading ? "Checking stock…" : `${rows.length} item${rows.length === 1 ? "" : "s"} to restock${here ? "" : " across every location"} · projects and dismissed items left out`}
        actions={<Button variant="outline" className="min-h-11 md:min-h-9" onClick={() => refetch()} disabled={isRefetching} data-testid="button-refresh-stock"><RefreshCw className={isRefetching ? "animate-spin" : undefined} />{isRefetching ? "Checking…" : "Refresh"}</Button>}
        stats={[
          { value: rows.length, label: "To restock", onClick: () => setFilter("all"), active: filter === "all", testId: "card-summary-total" },
          { value: out.length, label: "Out", tone: out.length ? "danger" : undefined, onClick: () => setFilter((f) => (f === "out" ? "all" : "out")), active: filter === "out", testId: "card-summary-critical" },
          { value: low.length, label: "Running low", tone: low.length ? "warn" : undefined, onClick: () => setFilter((f) => (f === "low" ? "all" : "low")), active: filter === "low", testId: "card-summary-low" },
        ]}
      />

      {isLoading ? (
        <div className="space-y-2">{[1, 2, 3].map((i) => <Skeleton key={i} className="h-14 rounded-xl" />)}</div>
      ) : shown.length === 0 ? (
        <EmptyState
          className="rounded-xl border border-line bg-surface"
          icon={CheckCircle2}
          title={filter === "all" ? "Nothing needs restocking" : filter === "out" ? "Nothing is out" : "Nothing is running low"}
          description={filter === "all" ? "Items show up here when a sundry runs low or empty, a device or piece of equipment hits 0, or wire drops to its low length." : undefined}
          onClearFilter={filter === "all" ? undefined : () => setFilter("all")}
          testId="empty-low-stock"
        />
      ) : (
        groups.map((g) => (
          <ListGroup
            key={g.location?.id ?? "unknown"}
            title={!locationSlug && g.location ? (
              <Link href={`/low-stock/${g.location.slug || g.location.id}`} className="flex min-h-8 items-center gap-0.5 text-inherit no-underline hover:text-ink" data-testid={`button-location-low-stock-${g.location.id}`}>
                {g.location.name} · {g.items.length}<ChevronRight aria-hidden className="size-3.5" />
              </Link>
            ) : `${g.location?.name ?? "Unknown location"} · ${g.items.length}`}
            testId={`section-location-${g.location?.type ?? "unknown"}`}
          >
            {g.items.map((item) => {
              const level = stockLevel(item) ?? "low";
              return (
                <ListRow
                  key={item.id}
                  title={item.name}
                  meta={`${item.folderName} · ${restockSuggestion(item)}`}
                  end={<span className="flex items-center gap-2"><span className="text-small tabular-nums text-ink-muted">{shortfallText(item)}</span><StatusBadge tone={STOCK_BADGE[level].tone}>{STOCK_BADGE[level].label}</StatusBadge></span>}
                  href={`/item/${item.id}`}
                  testId={`card-low-stock-item-${item.id}`}
                />
              );
            })}
          </ListGroup>
        ))
      )}
    </div>
  );
}

export default function LowStockPage() {
  return <LowStockView />;
}

export function LowStockLocationPage() {
  const params = useParams<{ locationSlug: string }>();
  return <LowStockView locationSlug={params.locationSlug} />;
}
