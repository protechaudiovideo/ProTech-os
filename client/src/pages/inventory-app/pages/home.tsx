// Inventory home and search (D-45 redesign; INV-037 to INV-040). One page: the title with three headline numbers that
// filter the list (Low stock, Out of stock, Total items), a search field with a filter sheet (category, location,
// sort), then either the folders of each location (browsing) or the matching items as rows (searching or filtering).
// Rows open the item page; nothing is edited in a row. "Add item" is the + button on phones and the primary button
// on desktop; "Select" in the header turns on picking rows for the bottom action bar.
import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "wouter";
import { FolderPlus, ListChecks, MapPin, Plus, Search, SlidersHorizontal, X } from "lucide-react";
import { BottomSheet, EmptyState, ListGroup, ListRow, PageHeader, Segmented, StatusBadge, useFab } from "@/components/ds";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import type { Folder, Item, ItemCategory, Location } from "@shared/schema/inventory";
import type { ItemWithReservation } from "@shared/inventory/reserved-items";
import { useAuth } from "@/pages/inventory-app/lib/auth";
import { useAddItem } from "@/pages/inventory-app/lib/add-item-context";
import { useSelection } from "@/pages/inventory-app/lib/selection-context";
import { CATEGORY_LABEL, STATUS_ORDER, shortWhen, stockLevel, tracksQuantity, wireFeet } from "@/pages/inventory-app/lib/stock";
import { FolderRow, ItemRow, ReservedItemRow } from "@/pages/inventory-app/components/inventory/rows";
import { SelectBar, SelectBarSpacer } from "@/pages/inventory-app/components/inventory/select-bar";
import { AddLocationModal } from "@/pages/inventory-app/components/inventory/add-location-modal";

export type ItemWithContext = ItemWithReservation & {
  folderName: string;
  folderSlug: string;
  locationId: string;
  locationName: string;
  locationSlug: string;
};

type SortBy = "relevance" | "name" | "quantity" | "status" | "updatedAt";
type SortOrder = "asc" | "desc";
type StockFilter = "low" | "out" | "all" | null;

const SORTS: Record<SortBy, string> = { relevance: "Best match", name: "Name", quantity: "Quantity", status: "Status", updatedAt: "Last updated" };

const stored = <T extends string>(key: string, fallback: T, allowed?: readonly string[]): T => {
  try {
    const v = sessionStorage.getItem(key);
    return v && (!allowed || allowed.includes(v)) ? (v as T) : fallback;
  } catch {
    return fallback;
  }
};

/** The part or model people look for in a meta line: the variant label, else the barcode. */
export function partOf(item: Pick<Item, "variantLabel" | "barcode">) {
  return item.variantLabel || item.barcode || null;
}

function sortItems(items: ItemWithContext[], by: SortBy, order: SortOrder) {
  if (by === "relevance") return items;
  const amount = (i: Item) => (tracksQuantity(i) ? i.quantity ?? 0 : i.category === "wire" ? wireFeet(i.wireLengthFt) : 0);
  const status = (i: Item) => (i.consumableStatus ? STATUS_ORDER.indexOf(i.consumableStatus) : -1);
  const cmp: Record<Exclude<SortBy, "relevance">, (a: ItemWithContext, b: ItemWithContext) => number> = {
    name: (a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }),
    quantity: (a, b) => amount(a) - amount(b),
    status: (a, b) => status(a) - status(b),
    updatedAt: (a, b) => new Date(a.updatedAt).getTime() - new Date(b.updatedAt).getTime(),
  };
  const sorted = [...items].sort(cmp[by]);
  return order === "desc" ? sorted.reverse() : sorted;
}

export default function HomePage() {
  const { user } = useAuth();
  const canEdit = !!user && user.role !== "viewer";
  const isAdmin = user?.role === "admin";
  const { openAddItem } = useAddItem();
  const { selectMode, setSelectMode, selectedIds, toggleSelection } = useSelection();

  const [query, setQuery] = useState(() => stored<string>("search:query", ""));
  const [debounced, setDebounced] = useState(query);
  const [category, setCategory] = useState<ItemCategory | "all">(() => stored("search:category", "all", ["all", "device", "equipment", "consumable", "wire"]));
  const [location, setLocation] = useState<string>(() => stored<string>("search:location", "all"));
  const [sortBy, setSortBy] = useState<SortBy>(() => stored("search:sortBy", "relevance", Object.keys(SORTS)));
  const [sortOrder, setSortOrder] = useState<SortOrder>(() => stored("search:sortOrder", "asc", ["asc", "desc"]));
  const [stock, setStock] = useState<StockFilter>(() => stored<"low" | "out" | "all" | "">("search:stock", "", ["low", "out", "all"]) || null);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [addLocationOpen, setAddLocationOpen] = useState(false);

  // The query and filters survive a reload and coming back to this page (INV-038).
  useEffect(() => {
    try {
      sessionStorage.setItem("search:query", query);
      sessionStorage.setItem("search:category", category);
      sessionStorage.setItem("search:location", location);
      sessionStorage.setItem("search:sortBy", sortBy);
      sessionStorage.setItem("search:sortOrder", sortOrder);
      sessionStorage.setItem("search:stock", stock ?? "");
    } catch { /* private window: nothing to keep */ }
  }, [query, category, location, sortBy, sortOrder, stock]);

  useEffect(() => {
    const t = setTimeout(() => setDebounced(query.trim()), 300);
    return () => clearTimeout(t);
  }, [query]);

  const { data: locations = [] } = useQuery<Location[]>({ queryKey: ["/api/locations"] });
  const { data: folders = [] } = useQuery<Folder[]>({ queryKey: ["/api/folders/all"] });
  // Every item with its folder and location: the counts, the folder meta lines and the stock filters read it.
  const { data: everything, isLoading: loadingAll } = useQuery<ItemWithContext[]>({ queryKey: ["/api/items/search", {}] });

  const filters = { q: debounced || undefined, category: category !== "all" ? category : undefined, locationId: location !== "all" ? location : undefined };
  const searching = !!(filters.q || filters.category || filters.locationId);
  const { data: found, isLoading: loadingFound } = useQuery<ItemWithContext[]>({ queryKey: ["/api/items/search", filters], enabled: searching });

  const projectIds = useMemo(() => new Set(locations.filter((l) => l.name.trim().toLowerCase() === "projects").map((l) => l.id)), [locations]);
  const stockItems = useMemo(() => (everything ?? []).filter((i) => !i.isReserved && !projectIds.has(i.locationId)), [everything, projectIds]);
  const counted = (level: "low" | "out") => stockItems.filter((i) => !i.lowStockDismissed && stockLevel(i) === level);
  const lowItems = counted("low");
  const outItems = counted("out");
  const lastChange = stockItems.reduce<string | null>((a, i) => (!a || new Date(i.updatedAt) > new Date(a) ? String(i.updatedAt) : a), null);

  const listing = searching || stock !== null;
  const results = useMemo(() => {
    let list: ItemWithContext[] = searching ? found ?? [] : stock === "low" ? lowItems : stock === "out" ? outItems : stockItems;
    if (searching && stock === "low") list = list.filter((i) => !i.isReserved && stockLevel(i) === "low");
    if (searching && stock === "out") list = list.filter((i) => !i.isReserved && stockLevel(i) === "out");
    return sortItems(list, sortBy, sortOrder);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searching, found, stock, stockItems, sortBy, sortOrder]);
  const loadingResults = searching ? loadingFound : loadingAll;
  const pickable = results.filter((i) => !i.isReserved);

  // Folder meta: how many items (subfolders included) and how many need restocking.
  const folderStats = useMemo(() => {
    const parent = new Map(folders.map((f) => [f.id, f.parentFolderId]));
    const stats = new Map<string, { items: number; low: number }>();
    for (const item of everything ?? []) {
      if (item.isReserved) continue;
      for (let id: string | null | undefined = item.folderId; id; id = parent.get(id)) {
        const s = stats.get(id) ?? { items: 0, low: 0 };
        s.items += 1;
        if (!item.lowStockDismissed && stockLevel(item)) s.low += 1;
        stats.set(id, s);
      }
    }
    return stats;
  }, [folders, everything]);

  // Pages without rows to pick leave select mode.
  useEffect(() => {
    if (!listing && selectMode) setSelectMode(false);
  }, [listing, selectMode, setSelectMode]);

  useFab(canEdit && !selectMode ? { label: "Add item", icon: Plus, onClick: () => openAddItem(), testId: "fab-add-item" } : null);

  const toggleStock = (s: Exclude<StockFilter, null>) => setStock((cur) => (cur === s ? null : s));
  const hasFilters = category !== "all" || location !== "all";
  const clearAll = () => {
    setQuery("");
    setCategory("all");
    setLocation("all");
    setStock(null);
  };
  const locationName = (id: string) => locations.find((l) => l.id === id)?.name ?? "Location";
  const ordered = [...locations].sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0));

  return (
    <div className="mx-auto w-full max-w-5xl" data-testid="page-inventory-home">
      <PageHeader
        title="Inventory"
        description={everything ? `${stockItems.length} items in ${locations.length - projectIds.size} locations${lastChange ? ` · last change ${shortWhen(lastChange)}` : ""}` : "Van, packout and warehouse stock"}
        primaryAction={canEdit && !selectMode ? { label: "Add item", icon: Plus, onClick: () => openAddItem(), testId: "button-add-item" } : undefined}
        actions={<>
          {canEdit && listing && (
            <Button variant={selectMode ? "default" : "outline"} className="min-h-11 md:min-h-9" aria-pressed={selectMode} onClick={() => setSelectMode(!selectMode)} data-testid="button-select-mode">
              {selectMode ? "Done" : <><ListChecks />Select</>}
            </Button>
          )}
        </>}
        stats={[
          { value: lowItems.length, label: "Low stock", tone: lowItems.length ? "warn" : undefined, onClick: () => toggleStock("low"), active: stock === "low", testId: "stat-low-stock" },
          { value: outItems.length, label: "Out of stock", tone: outItems.length ? "danger" : undefined, onClick: () => toggleStock("out"), active: stock === "out", testId: "stat-out-of-stock" },
          { value: stockItems.length, label: "Total items", onClick: () => toggleStock("all"), active: stock === "all", testId: "stat-total-items" },
        ]}
      />

      <div className="flex items-center gap-2">
        <div className="relative min-w-0 flex-1">
          <Search aria-hidden className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-ink-muted" />
          <Input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search items, part numbers, tags"
            aria-label="Search inventory"
            className="h-11 rounded-xl border-control-border bg-surface pl-9 pr-10"
            data-testid="input-search"
          />
          {query && (
            <button type="button" onClick={() => setQuery("")} aria-label="Clear search" className="absolute right-1 top-1/2 flex size-9 -translate-y-1/2 items-center justify-center rounded-lg text-ink-muted hover:text-ink" data-testid="button-clear-search">
              <X className="size-4" />
            </button>
          )}
        </div>
        <Button variant="outline" className="relative size-11 shrink-0 p-0" aria-label="Filters and sort" onClick={() => setFiltersOpen(true)} data-testid="button-filters">
          <SlidersHorizontal className="!size-5" />
          {(hasFilters || sortBy !== "relevance") && <span aria-hidden className="absolute right-2 top-2 size-2 rounded-full bg-brand" />}
        </Button>
      </div>

      {(hasFilters || stock) && (
        <div className="mt-3 flex flex-wrap items-center gap-2" data-testid="active-filters">
          {stock && <Button variant="secondary" size="sm" onClick={() => setStock(null)}>{stock === "low" ? "Low stock" : stock === "out" ? "Out of stock" : "All items"}<X /></Button>}
          {category !== "all" && <Button variant="secondary" size="sm" onClick={() => setCategory("all")}>{CATEGORY_LABEL[category]}<X /></Button>}
          {location !== "all" && <Button variant="secondary" size="sm" onClick={() => setLocation("all")}>{locationName(location)}<X /></Button>}
        </div>
      )}

      {!listing ? (
        <div data-testid="home-folders">
          {loadingAll && !everything ? (
            <div className="mt-6 space-y-2">{[1, 2, 3].map((i) => <Skeleton key={i} className="h-14 rounded-xl" />)}</div>
          ) : ordered.length === 0 ? (
            <EmptyState className="mt-6" icon={MapPin} title="No locations yet" description="Locations are the van, the packout and the warehouse. An admin adds them from the … menu." />
          ) : (
            ordered.map((loc) => {
              const top = folders.filter((f) => f.locationId === loc.id && !f.parentFolderId).sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0));
              const href = `/location/${loc.slug || loc.id}`;
              if (projectIds.has(loc.id)) {
                return (
                  <ListGroup key={loc.id} title="Reserved for projects" testId={`group-location-${loc.id}`}>
                    <ListRow icon={MapPin} tone="info" title={loc.name} meta={`${top.length} project folder${top.length === 1 ? "" : "s"} · stock waiting to go out`} href={href} testId={`card-location-${loc.id}`} />
                  </ListGroup>
                );
              }
              const lowHere = stockItems.filter((i) => i.locationId === loc.id && !i.lowStockDismissed && stockLevel(i)).length;
              return (
                <ListGroup
                  key={loc.id}
                  title={<Link href={href} className="flex min-h-8 items-center text-inherit no-underline hover:text-ink" data-testid={`card-location-${loc.id}`}>{loc.name}</Link>}
                  action={lowHere > 0 ? <Link href={`/low-stock/${loc.slug || loc.id}`} className="flex min-h-8 items-center no-underline" data-testid={`link-low-${loc.id}`}><StatusBadge tone="warn">{lowHere} to restock</StatusBadge></Link> : undefined}
                  testId={`group-location-${loc.id}`}
                >
                  {top.length === 0 ? (
                    <ListRow icon={MapPin} title="No folders yet" meta="Open the location to add one" href={href} />
                  ) : (
                    top.map((f) => {
                      const s = folderStats.get(f.id);
                      const meta = [`${s?.items ?? 0} item${s?.items === 1 ? "" : "s"}`, s?.low ? `${s.low} to restock` : null].filter(Boolean).join(" · ");
                      return <FolderRow key={f.id} folder={f} meta={meta} href={`${href}/${f.slug || f.id}`} />;
                    })
                  )}
                </ListGroup>
              );
            })
          )}
          {isAdmin && (
            <Button variant="ghost" className="mt-3 min-h-11 text-brand" onClick={() => setAddLocationOpen(true)} data-testid="button-add-location"><FolderPlus />Add location</Button>
          )}
        </div>
      ) : (
        <div data-testid="search-results">
          {loadingResults ? (
            <div className="mt-6 space-y-2">{[1, 2, 3, 4].map((i) => <Skeleton key={i} className="h-14 rounded-xl" />)}</div>
          ) : results.length === 0 ? (
            <EmptyState
              className="mt-6"
              title={debounced ? `No items match “${debounced}”` : "Nothing matches these filters"}
              description={debounced ? "Try part of the name, a part number or a tag." : undefined}
              onClearFilter={clearAll}
              testId="empty-results"
            />
          ) : (
            <ListGroup
              title={`${results.length} ${results.length === 1 ? "item" : "items"}${searching && debounced ? ` for “${debounced}”` : ""}`}
              testId="list-results"
            >
              {results.map((item) =>
                item.isReserved ? (
                  <ReservedItemRow key={item.id} item={item} />
                ) : (
                  <ItemRow
                    key={item.id}
                    item={item}
                    meta={[item.locationName, partOf(item) ?? item.folderName].filter(Boolean).join(" · ")}
                    href={`/item/${item.id}`}
                    selectMode={selectMode}
                    selected={selectedIds.has(item.id)}
                    onToggle={toggleSelection}
                  />
                ),
              )}
            </ListGroup>
          )}
          <SelectBarSpacer />
        </div>
      )}

      <SelectBar items={pickable} />

      <BottomSheet
        open={filtersOpen}
        onOpenChange={setFiltersOpen}
        title="Filters and sort"
        description="Narrow the list by category or location, and choose the order."
        testId="sheet-filters"
        footer={<>
          {(hasFilters || sortBy !== "relevance") && (
            <Button variant="outline" onClick={() => { setCategory("all"); setLocation("all"); setSortBy("relevance"); setSortOrder("asc"); }} data-testid="button-clear-filters">Clear filters</Button>
          )}
          <Button onClick={() => setFiltersOpen(false)} data-testid="button-filters-done">Show items</Button>
        </>}
      >
        <div className="grid gap-4">
          <div className="grid gap-1.5">
            <Label htmlFor="filter-category">Category</Label>
            <Select value={category} onValueChange={(v) => setCategory(v as ItemCategory | "all")}>
              <SelectTrigger id="filter-category" className="h-11" data-testid="select-filter-category"><SelectValue placeholder="All categories" /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All categories</SelectItem>
                {(Object.keys(CATEGORY_LABEL) as ItemCategory[]).map((c) => <SelectItem key={c} value={c}>{CATEGORY_LABEL[c]}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="filter-location">Location</Label>
            <Select value={location} onValueChange={setLocation}>
              <SelectTrigger id="filter-location" className="h-11" data-testid="select-filter-location"><SelectValue placeholder="All locations" /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All locations</SelectItem>
                {ordered.filter((l) => !projectIds.has(l.id)).map((l) => <SelectItem key={l.id} value={l.id}>{l.name}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="filter-sort">Sort by</Label>
            <Select value={sortBy} onValueChange={(v) => setSortBy(v as SortBy)}>
              <SelectTrigger id="filter-sort" className="h-11" data-testid="select-sort-by"><SelectValue /></SelectTrigger>
              <SelectContent>
                {(Object.keys(SORTS) as SortBy[]).map((s) => <SelectItem key={s} value={s}>{SORTS[s]}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          {sortBy !== "relevance" && (
            <Segmented
              aria-label="Order"
              value={sortOrder}
              onChange={setSortOrder}
              options={[{ value: "asc", label: "Ascending", testId: "button-sort-asc" }, { value: "desc", label: "Descending", testId: "button-sort-desc" }]}
            />
          )}
        </div>
      </BottomSheet>

      <AddLocationModal open={addLocationOpen} onOpenChange={setAddLocationOpen} />
    </div>
  );
}
