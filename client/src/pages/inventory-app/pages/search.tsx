import { SearchField } from '@/components/ui/search-field';
import { createPortal } from "react-dom";
import { FolderSearchSlot } from "../components/layout/main-layout";
import { useIsPhone } from "@/components/ds/use-phone";
import { LoadError } from '@/components/load-error';
import { useContext, useState, useEffect, useLayoutEffect, useMemo, useCallback, memo } from "react";
import { useQuery } from "@tanstack/react-query";
import { useAddItem } from "@/pages/inventory-app/lib/add-item-context";
import { ItemRow } from "@/pages/inventory-app/components/inventory/item-row";
import { EditItemModal } from "@/pages/inventory-app/components/inventory/edit-item-modal";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "@/components/ui/sheet";
import {
  Filter,
  Package,
  SortAsc,
  SortDesc,
} from "lucide-react";
import type { Item, ItemCategory, Location } from "@shared/schema/inventory";
import { useLocation, useSearch } from "wouter";
import { ChevronDown, ChevronRight, ChevronsDownUp, ChevronsUpDown } from "lucide-react";
import { useSelection } from "@/pages/inventory-app/lib/selection-context";
import { useAddAction } from "@/pages/inventory-app/lib/add-action-context";
import { isProjectsLocation } from "@shared/inventory/reserved-items";

import { useGroupDisclosure } from '../components/inventory/group-disclosure';
import { StockIndex, StockToolbar, GroupIcon, groupSlug, stockLocation } from '../components/inventory/stock-navigation';
import { getQueryFn } from '../lib/queryClient';
import { stockView, stockLabel, type StockItem, type SortBy, type SortOrder } from '../lib/stock-view';
import type { QueryFunction } from '@tanstack/react-query';

const fetchPage = getQueryFn<StockItem[]>({ on401: 'throw' });
// Text search defaults to 50 results. Group counts must include every match.
const fetchStock: QueryFunction<StockItem[]> = async context => {
  const [path, filters] = context.queryKey as [string, { q?: string }];
  if (!filters.q) return fetchPage(context);
  const records: StockItem[] = [];
  const limit = 100;
  while (true) {
    context.signal.throwIfAborted();
    const queryKey = [path, { ...filters, limit, offset: records.length }];
    const page = await fetchPage({ ...context, queryKey });
    records.push(...page);
    if (page.length < limit) return records;
  }
};

// Memoized wrapper for ungrouped item - receives selectMode as prop, so rows do not re-render on selection changes
const SearchItemRow = memo(function SearchItemRow({
  item,
  stockLocation,
  onEdit,
  selectMode,
  isItemSelected,
  onToggleSelection,
}: {
  item: StockItem;
  stockLocation?: string;
  onEdit: (item: Item) => void;
  selectMode: boolean;
  isItemSelected: boolean;
  onToggleSelection: (id: string) => void;
}) {
  const handleSelectChange = useCallback(() => {
    onToggleSelection(item.id);
  }, [onToggleSelection, item.id]);

  return (
    <ItemRow
      item={item}
      stockLocation={stockLocation}
      onEdit={onEdit}
      selectable={selectMode}
      selected={isItemSelected}
      onSelectChange={handleSelectChange}
    />
  );
});

// The shell resets scroll on a route change. Keep one return position for
// the stock list that opened a catalog product, once the rows are mounted.
let catalogReturn: { search: string; top: number } | undefined;

export default function SearchPage() {
  const phone = useIsPhone();
  const searchSlot = useContext(FolderSearchSlot);
  const { selectMode, toggleSelection, isSelected } = useSelection();
  const { registerAddAction, unregisterAddAction } = useAddAction();
  const [, navigate] = useLocation();
  const search = useSearch();
  const params = useMemo(() => new URLSearchParams(search), [search]);
  const query = params.get('q') ?? '';
  const [debouncedQuery, setDebouncedQuery] = useState(query);
  // A link from Projects can start a different search. Don't hide matching rows
  // behind category or group filters from the previous list.
  const [restore] = useState(() => search === sessionStorage.getItem('search:scope'));
  const [category, setCategory] = useState<ItemCategory | "all">(
    () => (restore && sessionStorage.getItem("search:category") as ItemCategory) || "all"
  );
  const places = useQuery<Location[]>({ queryKey: ["/api/locations"] });
  const locations = useMemo(() => places.data?.filter(place => !isProjectsLocation(place.name)) ?? [], [places.data]);
  const requested = params.get('location') || 'warehouse';
  const place = requested === 'all' ? undefined
    : stockLocation(locations, requested) ?? stockLocation(locations, 'warehouse') ?? locations[0];
  const location = place?.id ?? 'all';
  const extraLocation = place && stockLocation(locations, place.type)?.id !== place.id;

  function showStock(id: string, text: string) {
    const next = new URLSearchParams(params);
    const selected = locations.find(item => item.id === id);
    const key = selected && stockLocation(locations, selected.type)?.id === id ? selected.type : id;
    next.set('location', key);
    if (text) next.set('q', text);
    else next.delete('q');
    navigate('?' + next, { replace: true });
    setGroup('all');
  }

  const [sortBy, setSortBy] = useState<SortBy>(() => (sessionStorage.getItem("search:sortBy") as SortBy) || "name");
  const [sortOrder, setSortOrder] = useState<SortOrder>(
    () => (sessionStorage.getItem("search:sortOrder") as SortOrder) || "asc"
  );

  // Persist search state so returning to this page restores the last results
  useEffect(() => {
    sessionStorage.setItem("search:scope", search);
    sessionStorage.setItem("search:category", category);
    sessionStorage.setItem("search:location", location);
    sessionStorage.setItem("search:sortBy", sortBy);
    sessionStorage.setItem("search:sortOrder", sortOrder);
  }, [search, category, location, sortBy, sortOrder]);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [editingItem, setEditingItem] = useState<Item | null>(null);

  const { openAddItem } = useAddItem();

  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedQuery(query);
    }, 300);
    return () => clearTimeout(timer);
  }, [query]);


  // Let Add Item preselect the Warehouse inventory bin. Preselecting only
  // the warehouse ID would suppress the dialog's default bin and group.
  const addLocation = place?.name.toLowerCase() === 'warehouse' ? undefined : place?.id;
  useEffect(() => {
    registerAddAction({
      onAdd: () => openAddItem(addLocation ? { locationId: addLocation } : undefined),
    });
    return () => unregisterAddAction();
  }, [registerAddAction, unregisterAddAction, openAddItem, addLocation]);

  const searchFilters = {
    q: debouncedQuery.trim() || undefined,
    category: category !== "all" ? category : undefined,
    locationId: location !== "all" ? location : undefined,
  };


  const { data: results, isLoading, error, refetch } = useQuery<StockItem[]>({
    queryKey: ["/api/items/search", searchFilters],
    queryFn: fetchStock,
    enabled: places.isSuccess,
  });
  const [group, setGroup] = useState(() => (restore && sessionStorage.getItem('search:group')) || 'all');
  const [shelves, setShelves] = useState(() => sessionStorage.getItem('search:shelves') === 'true');
  const vans = useMemo(() => new Set(locations.filter(l => l.type === 'van').map(l => l.id)), [locations]);
  const van = vans.has(location);
  const searching = Boolean(searchFilters.q || searchFilters.category);
  const view = useMemo(() => stockView(results ?? [], group, van && shelves, sortBy, sortOrder, searching),
    [results, group, van, shelves, sortBy, sortOrder, searching]);
  const { sections, current, entries } = view;
  const resultCount = sections.reduce((count, section) => count + section.items.length, 0);
  useLayoutEffect(() => () => {
    if (window.location.pathname.startsWith('/inventory/catalog/')) {
      catalogReturn = { search, top: window.scrollY };
    }
  }, [search]);
  useEffect(() => {
    if (!results || !catalogReturn) return;
    const saved = catalogReturn;
    catalogReturn = undefined;
    if (saved.search === search) window.scrollTo({ top: saved.top, behavior: 'instant' });
  }, [results, search]);
  const groups = useGroupDisclosure(true, searching || location !== 'all' || current.key !== 'all'
    ? JSON.stringify([debouncedQuery, category, location, current.key, shelves]) : undefined);
  const keys = sections.map(section => section.key);
  const open = keys.every(groups.isOpen);
  const Expand = open ? ChevronsDownUp : ChevronsUpDown;

  useEffect(() => {
    sessionStorage.setItem('search:group', group);
    sessionStorage.setItem('search:shelves', String(shelves));
  }, [group, shelves]);

  function choose(key: string) {
    setGroup(key);
    window.scrollTo({ top: 0, behavior: 'instant' });
  }
  function setLocation(id: string) {
    showStock(id, query);
    window.scrollTo({ top: 0, behavior: 'instant' });
  }
  const clearFilters = () => {
    setCategory("all");
    if (extraLocation) setLocation("all");
    setSortBy("name");
    setSortOrder("asc");
  };
  const hasFilters = category !== "all" || extraLocation || sortBy !== 'name' || sortOrder !== 'asc';
  const picker = { current, entries, choose };

  return (
    <>
      <div className="@container/stock flex-1 px-4 pb-4 sm:px-6 md:pb-20 lg:pb-6">
        {searchSlot && createPortal(<div className="relative flex items-center">
          <SearchField inToolbar className="flex-1" value={query} onChange={e => showStock(places.isSuccess ? location : requested, e.target.value)}
           label="Search inventory" placeholder="Search inventory" trailingIconInset
            data-testid={phone ? "input-mobile-search" : "input-search"} />
          <Sheet open={filtersOpen} onOpenChange={setFiltersOpen}>
            <SheetTrigger asChild>
              <Button variant="ghost" size="sm" iconOnly="always" data-tap="inline" tone="muted" className="absolute! right-1" aria-label="Filters and sort" data-testid="button-filters">
                <Filter className="w-4 h-4" />
                {hasFilters && (
                  <span className="absolute top-0.5 right-0.5 w-2 h-2 bg-primary rounded-full" />
                )}
              </Button>
            </SheetTrigger>
            <SheetContent side="right" className="w-80 max-w-full overflow-y-auto">
              <SheetHeader>
                <SheetTitle>Filters & Sort</SheetTitle>
              </SheetHeader>
              <div className="space-y-4 mt-4">
                <div className="space-y-2">
                  <label className="text-sm font-medium">Category</label>
                  <Select value={category} onValueChange={(v) => { setCategory(v as ItemCategory | "all"); choose("all"); }}>
                    <SelectTrigger aria-label="Category" data-testid="select-filter-category">
                      <SelectValue placeholder="All categories" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="all">All categories</SelectItem>
                      <SelectItem value="device">Device</SelectItem>
                      <SelectItem value="equipment">Equipment</SelectItem>
                      <SelectItem value="consumable">Sundries</SelectItem>
                      <SelectItem value="wire">Wire</SelectItem>
                    </SelectContent>
                  </Select>
                </div>

                <div className="space-y-2">
                  <label className="text-sm font-medium">Location</label>
                  <Select value={location} onValueChange={setLocation}>
                    <SelectTrigger aria-label="Location" data-testid="select-filter-location">
                      <SelectValue placeholder="All locations" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="all">All locations</SelectItem>
                      {locations.map((item) => (
                        <SelectItem key={item.id} value={item.id}>
                          {item.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>

                <div className="space-y-2">
                  <label className="text-sm font-medium">Sort By</label>
                  <Select value={sortBy} onValueChange={(v) => setSortBy(v as SortBy)}>
                    <SelectTrigger aria-label="Sort by" data-testid="select-sort-by">
                      <SelectValue placeholder="Sort by" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="name">Name</SelectItem>
                      <SelectItem value="quantity">Quantity</SelectItem>
                      <SelectItem value="status">Status</SelectItem>
                      <SelectItem value="updatedAt">Last Updated</SelectItem>
                    </SelectContent>
                  </Select>
                </div>

                <div className="flex gap-2">
                  <Button
                    variant={sortOrder === "asc" ? "secondary" : "outline"}
                    className="flex-1"
                    onClick={() => setSortOrder("asc")}
                    data-testid="button-sort-asc"
                  >
                    <SortAsc className="w-4 h-4 mr-2" />
                    Ascending
                  </Button>
                  <Button
                    variant={sortOrder === "desc" ? "secondary" : "outline"}
                    className="flex-1"
                    onClick={() => setSortOrder("desc")}
                    data-testid="button-sort-desc"
                  >
                    <SortDesc className="w-4 h-4 mr-2" />
                    Descending
                  </Button>
                </div>

                <Button className="w-full" onClick={() => setFiltersOpen(false)} data-testid="button-show-results">
                  {!places.isSuccess || isLoading || error ? "Done" : `Show ${resultCount} ${resultCount === 1 ? "result" : "results"}`}
                </Button>
                {hasFilters && (
                  <Button variant="ghost" className="w-full" onClick={clearFilters} data-testid="button-clear-filters">
                    Clear Filters
                  </Button>
                )}
              </div>
            </SheetContent>
          </Sheet>
        </div>, searchSlot)}

        <StockToolbar {...picker} locations={locations} location={places.isSuccess ? location : requested} onLocation={setLocation}
          van={van} shelves={shelves} onShelves={value => { setShelves(value); choose(current.key); }}>
          {keys.length > 0 && (
            <Button surface="tool" data-testid="button-toggle-all-groups" aria-label={open ? 'Collapse all' : 'Expand all'}
              className="shrink-0" onClick={() => groups.setOpen(keys, !open)}>
              <Expand aria-hidden />
              <span className="hidden @lg/stock:inline">{open ? 'Collapse all' : 'Expand all'}</span>
            </Button>
          )}
        </StockToolbar>
        {extraLocation && (
          <Button surface="tool" className="mt-2" aria-label={'Remove location filter ' + place.name}
            onClick={() => setLocation('all')}>{place.name} ×</Button>
        )}
        {category !== 'all' && (
          <Button surface="tool" className="mt-2 capitalize" aria-label={'Remove category filter ' + category}
            onClick={() => setCategory('all')}>{category === 'consumable' ? 'Sundries' : category} ×</Button>
        )}
        {places.isError ? <LoadError label="locations" error={places.error} retry={places.refetch} />
          : error ? <LoadError label="inventory" error={error} retry={refetch} /> : places.isLoading || isLoading ? (
          <div className="space-y-2 py-2">{[1, 2, 3].map(key => <Skeleton key={key} className="h-10" />)}</div>
        ) : !sections.length ? (
          <div className="py-6 text-center text-sm">
            <Package className="size-icon mx-auto mb-2 text-ink-muted" aria-hidden />
            <h2 className="font-medium">{searchFilters.q ? `No results for “${searchFilters.q}”` : 'No items found'}</h2>
            {(hasFilters || searchFilters.q || location !== 'all') && <Button variant="ghost" size="sm" tone="brand"
              onClick={() => { clearFilters(); showStock('all', ''); }}>Show all stock</Button>}
          </div>
        ) : (
          <div className="mt-2 grid grid-cols-1 items-start gap-4 @5xl/stock:grid-cols-[12rem_minmax(0,1fr)]">
            <StockIndex {...picker} />
            <div className="min-w-0 space-y-3">
              {sections.map(({ key, name, items, shelf }) => {
                const expanded = groups.isOpen(key);
                return (
                  <section key={key}>
                    <h2>
                      <Button surface="group-heading" aria-expanded={expanded} data-testid={'button-group-' + groupSlug(name)}
                        onClick={() => groups.setOpen([key], !expanded)}>
                        <GroupIcon name={name} shelf={shelf} />
                        {name}
                        <span className="font-medium tabular-nums text-ink-muted">({items.length})</span>
                        {expanded ? <ChevronDown className="ml-auto size-icon text-ink-muted" aria-hidden />
                          : <ChevronRight className="ml-auto size-icon text-ink-muted" aria-hidden />}
                      </Button>
                    </h2>
                    <div hidden={!expanded} className="inventory-rows inventory-stock-list border-y border-border/60 bg-card">
                      {items.map(item => (
                        <SearchItemRow key={item.id} item={item} onEdit={setEditingItem}
                          selectMode={selectMode} isItemSelected={isSelected(item.id)} onToggleSelection={toggleSelection}
                          stockLocation={stockLabel(item, location === 'all', vans.has(item.locationId), van && shelves)} />
                      ))}
                    </div>
                  </section>
                );
              })}

            </div>
          </div>
        )}
      </div>
      {editingItem && (
        <EditItemModal
          item={editingItem}
          open={!!editingItem}
          onOpenChange={(open) => !open && setEditingItem(null)}
        />
      )}

    </>
  );
}

export { SearchPage as SearchPageContent };
