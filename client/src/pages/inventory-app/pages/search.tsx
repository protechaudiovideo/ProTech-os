import { getFolderIcon } from "../components/inventory/add-folder-modal";
import { InventoryPath } from "../components/inventory/inventory-path";
import { useIsPhone } from "@/components/ds/use-phone";
import { ToggleAllGroups, useGroupDisclosure } from "@/pages/inventory-app/components/inventory/group-disclosure";
import { LoadError } from '@/components/load-error';
import { useState, useEffect, useMemo, useCallback, memo } from "react";
import { useQuery } from "@tanstack/react-query";
import { useAddItem } from "@/pages/inventory-app/lib/add-item-context";
import { ItemRow } from "@/pages/inventory-app/components/inventory/item-row";
import { GroupedItemRow } from "@/pages/inventory-app/components/inventory/grouped-item-row";
import { ReservedItemRow } from "@/pages/inventory-app/components/inventory/reserved-item-row";
import { EditItemModal } from "@/pages/inventory-app/components/inventory/edit-item-modal";
import { BatchEditModal } from "@/pages/inventory-app/components/inventory/batch-edit-modal";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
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
  Search,
  Filter,
  X,
  Package,
  SortAsc,
  SortDesc,
} from "lucide-react";
import type { Item, ItemCategory, Location } from "@shared/schema/inventory";
import { Link, useLocation } from "wouter";
import { MapPin, Folder, ChevronRight } from "lucide-react";
import { useSelection } from "@/pages/inventory-app/lib/selection-context";
import { useAddAction } from "@/pages/inventory-app/lib/add-action-context";
import { isProjectsLocation, type ItemWithReservation } from "@shared/inventory/reserved-items";

type ItemWithContext = ItemWithReservation & {
  folderName: string;
  folderSlug: string;
  locationId: string;
  locationName: string;
  locationSlug: string;
};

type FolderWithItems = {
  folderId: string;
  folderName: string;
  folderSlug: string;
  groupedItems: Map<string, ItemWithContext[]>;
  ungroupedItems: ItemWithContext[];
  itemCount: number;
  availableQuantity: number;
  reservedQuantity: number;
};

type GroupedResults = {
  locationId: string;
  locationName: string;
  locationSlug: string;
  folders: FolderWithItems[];
};

type SortBy = "name" | "quantity" | "status" | "updatedAt";
type SortOrder = "asc" | "desc";

// Memoized wrapper for ungrouped item - receives selectMode as prop, so rows do not re-render on selection changes
const SearchItemRow = memo(function SearchItemRow({
  item,
  locationSlug,
  folderSlug,
  onEdit,
  selectMode,
  isItemSelected,
  onToggleSelection,
  onNavigate,
}: {
  item: ItemWithContext;
  locationSlug: string;
  folderSlug: string;
  onEdit: (item: Item) => void;
  selectMode: boolean;
  isItemSelected: boolean;
  onToggleSelection: (id: string) => void;
  onNavigate: (path: string) => void;
}) {
  const handleSelectChange = useCallback(() => {
    onToggleSelection(item.id);
  }, [onToggleSelection, item.id]);

  return (
    <ItemRow
      item={item}
      onEdit={onEdit}
      onLocate={() => onNavigate(`/location/${locationSlug}/${folderSlug}?highlight=${item.id}`)}
      selectable={selectMode}
      selected={isItemSelected}
      onSelectChange={handleSelectChange}
    />
  );
});

// Memoized wrapper for grouped items - receives selectMode as prop, so rows do not re-render on selection changes
const searchGroupKey = (folderId: string, name: string) => JSON.stringify([folderId, name]);

const SearchGroupedRow = memo(function SearchGroupedRow({
  expanded,
  setOpen,
  groupName,
  items,
  folderId,
  locationSlug,
  folderSlug,
  onEdit,
  selectMode,
  selectedIds,
  onToggleSelection,
  onNavigate,
}: {
  expanded: boolean;
  setOpen: (keys: string[], open: boolean) => void;
  groupName: string;
  items: ItemWithContext[];
  folderId: string;
  locationSlug: string;
  folderSlug: string;
  onEdit: (item: Item) => void;
  selectMode: boolean;
  selectedIds: Set<string>;
  onToggleSelection: (id: string) => void;
  onNavigate: (path: string) => void;
}) {
  const handleItemClick = useCallback((item: Item) => {
    if (selectMode) {
      onToggleSelection(item.id);
    } else {
      onNavigate(`/location/${locationSlug}/${folderSlug}?highlight=${item.id}`);
    }
  }, [selectMode, onToggleSelection, onNavigate, locationSlug, folderSlug]);

  return (
    <div className="py-0.5">
      <GroupedItemRow
        groupName={groupName}
        groupId={items[0]?.groupId || undefined}
        folderId={folderId}
        items={items}
        onEdit={onEdit}
        onItemClick={handleItemClick}
        selectable={selectMode}
        selectedIds={selectedIds}
        onSelectChange={onToggleSelection}
        hideDragHandle={true}
        expanded={expanded}
        onToggle={() => setOpen([searchGroupKey(folderId, groupName)], !expanded)}
      />
    </div>
  );
});

export default function SearchPage() {
  const phone = useIsPhone();
  const { selectMode, selectedIds, toggleSelection, clearSelection, isSelected } = useSelection();
  const { registerAddAction, unregisterAddAction } = useAddAction();
  const [, navigate] = useLocation();
  const [query, setQuery] = useState(() => sessionStorage.getItem("search:query") || "");
  const [debouncedQuery, setDebouncedQuery] = useState(() => sessionStorage.getItem("search:query") || "");
  const [category, setCategory] = useState<ItemCategory | "all">(
    () => (sessionStorage.getItem("search:category") as ItemCategory | "all") || "all"
  );
  const [location, setLocation] = useState<string>(() => {
    const savedLocation = sessionStorage.getItem("search:location");
    return savedLocation || "all";
  });
  const [sortBy, setSortBy] = useState<SortBy>(() => (sessionStorage.getItem("search:sortBy") as SortBy) || "name");
  const [sortOrder, setSortOrder] = useState<SortOrder>(
    () => (sessionStorage.getItem("search:sortOrder") as SortOrder) || "asc"
  );

  // Persist search state so returning to this page restores the last results
  useEffect(() => {
    sessionStorage.setItem("search:query", query);
    sessionStorage.setItem("search:category", category);
    sessionStorage.setItem("search:location", location);
    sessionStorage.setItem("search:sortBy", sortBy);
    sessionStorage.setItem("search:sortOrder", sortOrder);
  }, [query, category, location, sortBy, sortOrder]);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [editingItem, setEditingItem] = useState<Item | null>(null);
  const [batchEditOpen, setBatchEditOpen] = useState(false);
  const { openAddItem } = useAddItem();

  const { data: locations = [] } = useQuery<Location[]>({
    queryKey: ["/api/locations"],
  });

  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedQuery(query);
    }, 300);
    return () => clearTimeout(timer);
  }, [query]);

  // The mobile floating search field is the mobile version of this page's
  // search input. Keep its query connected to the same results.
  useEffect(() => {
    const handleMobileSearch = (event: Event) => {
      setQuery((event as CustomEvent<string>).detail);
    };

    window.addEventListener("inventory-search-query", handleMobileSearch);
    return () => window.removeEventListener("inventory-search-query", handleMobileSearch);
  }, []);

  // Register add action handler for the floating + button
  useEffect(() => {
    registerAddAction({
      onAdd: () => openAddItem(),
    });
    return () => unregisterAddAction();
  }, [registerAddAction, unregisterAddAction, openAddItem]);

  const searchFilters = {
    q: debouncedQuery || undefined,
    category: category !== "all" ? category : undefined,
    locationId: location !== "all" ? location : undefined,
  };
  
  const { data: results, isLoading, error, refetch } = useQuery<ItemWithContext[]>({
    queryKey: ["/api/items/search", searchFilters],
    enabled: location !== "",
  });

  // Group results by location, then by folder, pre-compute grouped/ungrouped items
  // Memoized to prevent recomputation during animations
  const { groupedResults, projectFolders, reservedCount } = useMemo(() => {
    const locationMap = new Map<string, GroupedResults>();
    const projectFolders = new Map<string, ItemWithContext[]>();
    let reservedCount = 0;

    results?.forEach((item) => {
      // Physical reservations live in project folders. Keep them out of editable stock groups.
      if (item.isReserved) {
        const folderId = item.reservedProjectFolderId ?? item.folderId;
        const items = projectFolders.get(folderId) ?? [];
        items.push(item);
        projectFolders.set(folderId, items);
        reservedCount++;
        return;
      }
      if (!locationMap.has(item.locationId)) {
        locationMap.set(item.locationId, {
          locationId: item.locationId,
          locationName: item.locationName,
          locationSlug: item.locationSlug || item.locationId,
          folders: [],
        });
      }
      
      const location = locationMap.get(item.locationId)!;
      let folder = location.folders.find((f) => f.folderId === item.folderId);
      
      if (!folder) {
        folder = {
          folderId: item.folderId,
          folderName: item.folderName,
          folderSlug: item.folderSlug || item.folderId,
          groupedItems: new Map(),
          ungroupedItems: [],
          itemCount: 0,
          availableQuantity: 0,
          reservedQuantity: 0,
        };
        location.folders.push(folder);
      }
      folder.itemCount++;
      folder.availableQuantity += item.availableQuantity ?? 0;
      folder.reservedQuantity += item.reservedQuantity ?? 0;
      
      // Pre-sort into grouped vs ungrouped
      if (item.groupName) {
        if (!folder.groupedItems.has(item.groupName)) {
          folder.groupedItems.set(item.groupName, []);
        }
        folder.groupedItems.get(item.groupName)!.push(item);
      } else {
        folder.ungroupedItems.push(item);
      }
    });
    const foldersById = new Map(Array.from(locationMap.values()).flatMap(group => group.folders.map(folder => [folder.folderId, folder] as const)));
    for (const item of results ?? []) {
      if (item.isReserved && item.originFolderId) {
        const origin = foldersById.get(item.originFolderId);
        if (origin) origin.reservedQuantity += item.reservedQuantity ?? 0;
      }
    }
    
    return { groupedResults: Array.from(locationMap.values()), projectFolders, reservedCount };
  }, [results]);

  const groups = useGroupDisclosure(true, debouncedQuery || category !== "all" || location !== "all"
    ? JSON.stringify([debouncedQuery, category, location]) : undefined);
  const groupKeys = useMemo(() => groupedResults.flatMap(result =>
    result.folders.flatMap(folder => Array.from(folder.groupedItems.keys(), name => searchGroupKey(folder.folderId, name)))
  ), [groupedResults]);

  const locationIcons = new Map(locations.map(loc => [loc.id, loc]));
  const locationIcon = (id: string) => {
    const loc = locationIcons.get(id);
    const Icon = loc ? getFolderIcon(loc.type) : MapPin;
    return <Icon aria-hidden className="mr-1 size-4 shrink-0 text-primary" style={{ color: loc?.iconColor ?? undefined }} />;
  };

  const clearFilters = () => {
    setCategory("all");
    setLocation("all");
    setSortBy("name");
    setSortOrder("asc");
  };

  const hasFilters = category !== "all" || location !== "all";

  // Memoize selected items to prevent recomputation during animations
  const selectedItems = useMemo(() => {
    return results?.filter((item) => !item.isReserved && selectedIds.has(item.id)) || [];
  }, [results, selectedIds]);

  const handleBatchComplete = () => {
    clearSelection();
  };

  return (
    <>
      <div className="flex-1 md:overflow-y-auto md:pb-20 lg:pb-6">
        <div className="px-4 pt-3 pb-4 lg:p-6 space-y-4">
          {/* Search Header */}
          <div className="space-y-3">
            <div className="flex items-center gap-3">
              <h1 className="font-heading text-xl font-semibold tracking-tight shrink-0">{phone ? "Inventory" : "Search Inventory"}</h1>
              {phone && (
                <Link href="/inventory" data-testid="nav-inventory" className="ml-auto inline-flex min-h-10 items-center gap-1.5 text-[13px] font-medium text-primary">
                  <Folder aria-hidden className="size-4" /> Locations
                </Link>
              )}

              <div className="relative hidden flex-1 items-center lg:flex">
                <Search className="absolute left-3 w-4 h-4 text-muted-foreground pointer-events-none" />
                <Input
                  type="text"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Search items, tags, locations..."
                  className="pl-10 pr-10 h-9 w-full"
                  data-testid="input-search"
                />
                {query && (
                  <button
                    type="button"
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                    onClick={() => setQuery("")}
                    data-testid="button-clear-search"
                  >
                    <X className="w-4 h-4" />
                  </button>
                )}
              </div>

              <Sheet open={filtersOpen} onOpenChange={setFiltersOpen}>
                <SheetTrigger asChild>
                  <Button variant="ghost" size="icon" className="ml-auto max-md:ml-0 h-8 w-8 max-md:size-10 min-h-0 relative text-muted-foreground" aria-label="Filters and sort" data-pilot-press="" data-testid="button-filters">
                    <Filter className="w-4 h-4" />
                    {hasFilters && (
                      <span className="absolute top-0.5 right-0.5 w-2 h-2 bg-primary rounded-full" />
                    )}
                  </Button>
                </SheetTrigger>
                <SheetContent motionPreset="panel" side="right" className="w-80 max-w-full overflow-y-auto">
                  <SheetHeader>
                    <SheetTitle>Filters & Sort</SheetTitle>
                  </SheetHeader>
                  <div className="space-y-4 mt-4">
                    <div className="space-y-2">
                      <label className="text-sm font-medium">Category</label>
                      <Select value={category} onValueChange={(v) => setCategory(v as ItemCategory | "all")}>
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
                          {locations
                            .filter((item) => !isProjectsLocation(item.name))
                            .map((item) => (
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
                      {isLoading || error ? "Done" : `Show ${results?.length ?? 0} ${results?.length === 1 ? "result" : "results"}`}
                    </Button>
                    {hasFilters && (
                      <Button variant="ghost" className="w-full" onClick={clearFilters} data-testid="button-clear-filters">
                        Clear Filters
                      </Button>
                    )}
                  </div>
                </SheetContent>
              </Sheet>
            </div>

            {/* Active Filters */}
            {hasFilters && (
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-sm text-muted-foreground">Filters:</span>
                {category !== "all" && (
                  <Badge variant="secondary" className="gap-1 capitalize">
                    {category}
                    <button onClick={() => setCategory("all")}>
                      <X className="w-3 h-3" />
                    </button>
                  </Badge>
                )}
                {location !== "all" && (
                  <Badge variant="secondary" className="gap-1 capitalize">
                    {location}
                    <button onClick={() => setLocation("all")}>
                      <X className="w-3 h-3" />
                    </button>
                  </Badge>
                )}
              </div>
            )}
          </div>

          {/* Results */}
          {error && <LoadError label="inventory results" error={error} retry={() => void refetch()} />}
          {isLoading && (
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3">
              {[1, 2, 3, 4, 5, 6].map((i) => (
                <Skeleton key={i} className="h-32" />
              ))}
            </div>
          )}

          {!error && !isLoading && results && results.length > 0 && (
            <div className="space-y-5">
              <div className="flex items-center justify-between gap-2">
                <p className="text-xs text-muted-foreground">
                  {results.length} {results.length === 1 ? "result" : "results"}
                  {groupedResults.length > 0 && ` · ${groupedResults.length} ${groupedResults.length === 1 ? "location" : "locations"}`}
                  {reservedCount > 0 && ` · ${reservedCount} reserved`}
                </p>
                <ToggleAllGroups keys={groupKeys} groups={groups} />
              </div>
              
              {groupedResults.map((locationGroup) => (
                <div 
                  key={locationGroup.locationId} 
                  className="space-y-1"
                  style={phone ? undefined : { contentVisibility: 'auto', containIntrinsicSize: 'auto 200px' }}
                >
                  {/* Location Header */}
                  {!phone && <Link href={`/location/${locationGroup.locationSlug}`}>
                    <div className="flex items-center gap-1.5 py-1.5 text-base font-semibold cursor-pointer hover:bg-muted/50 rounded-lg px-3">
                      {locationIcon(locationGroup.locationId)}
                      <span>{locationGroup.locationName}</span>
                      <ChevronRight className="w-4 h-4 ml-auto text-muted-foreground/70" />
                    </div>
                  </Link>}

                  {/* Folders within location */}
                  <div className="space-y-3">
                    {locationGroup.folders.map((folderGroup) => (
                      <div key={folderGroup.folderId} className={phone ? "space-y-2.5" : "space-y-0.5"}>
                        {phone ? (
                          <>
                            <InventoryPath
                              leading={locationIcon(locationGroup.locationId)}
                              parts={[
                                { name: locationGroup.locationName, href: `/location/${locationGroup.locationSlug}` },
                                { name: folderGroup.folderName, href: `/location/${locationGroup.locationSlug}/${folderGroup.folderSlug}` },
                              ]}
                              trailing={<span data-path-count={folderGroup.itemCount} className="shrink-0 text-xs tabular-nums text-muted-foreground">
                                {folderGroup.itemCount}
                              </span>}
                            />
                            {folderGroup.reservedQuantity > 0 && (
                              <p className="px-2 py-1 text-xs tabular-nums text-muted-foreground">
                                {folderGroup.availableQuantity} available, {folderGroup.reservedQuantity} reserved
                              </p>
                            )}
                          </>
                        ) : (
                          <Link href={`/location/${locationGroup.locationSlug}/${folderGroup.folderSlug}`} className="block">
                            <div className="-my-1 flex min-h-8 items-center gap-1.5 py-2 text-xs font-medium uppercase tracking-wide text-muted-foreground cursor-pointer hover:text-foreground rounded-md px-3">
                              <Folder className="w-3.5 h-3.5" />
                              <span className="min-w-0 break-words">{folderGroup.folderName}</span>
                              <span className="ml-auto shrink-0 normal-case tracking-normal tabular-nums">
                                {folderGroup.reservedQuantity > 0
                                  ? `${folderGroup.availableQuantity} available, ${folderGroup.reservedQuantity} reserved`
                                  : folderGroup.itemCount}
                              </span>
                            </div>
                          </Link>
                        )}

                        {/* Items within folder - using memoized wrapper components */}
                        <div data-folder-card="" className="rounded-xl bg-card divide-y divide-border/60 px-1 py-0.5">
                          {/* Render groups first */}
                          {Array.from(folderGroup.groupedItems.entries()).map(([groupName, items]) => (
                            <SearchGroupedRow
                              key={`group-${groupName}`}
                              expanded={groups.isOpen(searchGroupKey(folderGroup.folderId, groupName))}
                              setOpen={groups.setOpen}
                              groupName={groupName}
                              items={items}
                              folderId={folderGroup.folderId}
                              locationSlug={locationGroup.locationSlug}
                              folderSlug={folderGroup.folderSlug}
                              onEdit={setEditingItem}
                              selectMode={selectMode}
                              selectedIds={selectedIds}
                              onToggleSelection={toggleSelection}
                              onNavigate={navigate}
                            />
                          ))}
                          
                          {/* Render ungrouped items */}
                          {folderGroup.ungroupedItems.map((item) => (
                            <SearchItemRow
                              key={item.id}
                              item={item}
                              locationSlug={locationGroup.locationSlug}
                              folderSlug={folderGroup.folderSlug}
                              onEdit={setEditingItem}
                              selectMode={selectMode}
                              isItemSelected={isSelected(item.id)}
                              onToggleSelection={toggleSelection}
                              onNavigate={navigate}
                            />
                          ))}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              ))}
              {reservedCount > 0 && (
                <details
                  key={JSON.stringify(searchFilters)}
                  open={Boolean(debouncedQuery.trim()) || hasFilters}
                  className="group/reservations rounded-xl bg-card"
                  data-testid="project-reservations"
                >
                  <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 px-3 text-sm font-semibold [&::-webkit-details-marker]:hidden">
                    <Folder className="size-4 text-primary" aria-hidden />
                    Project reservations
                    <span className="ml-auto text-xs font-medium tabular-nums text-muted-foreground">{reservedCount}</span>
                    <ChevronRight className="size-4 text-muted-foreground group-open/reservations:rotate-90" aria-hidden />
                  </summary>
                  {Array.from(projectFolders, ([folderId, items]) => {
                    const project = items[0];
                    const quantity = items.reduce((total, item) => total + (item.reservedQuantity ?? item.quantity ?? 0), 0);
                    return (
                      <section key={folderId} className="border-t border-border/60">
                        <Link
                          href={project.reservedLink || `/location/${encodeURIComponent(project.locationSlug || project.locationId)}/${encodeURIComponent(project.folderSlug || folderId)}`}
                          className="flex min-h-10 items-center gap-2 px-3 py-1 text-sm font-medium text-primary"
                        >
                          <span className="min-w-0 [overflow-wrap:anywhere]">{project.reservedProjectName || project.folderName}</span>
                          <span className="ml-auto shrink-0 text-xs tabular-nums text-muted-foreground">{quantity} reserved</span>
                          <ChevronRight className="size-4 shrink-0" aria-hidden />
                        </Link>
                        <div className="divide-y divide-border/60">
                          {items.map((item) => (
                            <ReservedItemRow key={item.id} item={item} compact inProjectFolder />
                          ))}
                        </div>
                      </section>
                    );
                  })}
                  <Link href="/reservations" className="flex min-h-11 items-center gap-1 border-t border-border/60 px-3 text-sm text-primary">
                    All project reservations <ChevronRight className="size-4" aria-hidden />
                  </Link>
                </details>
              )}
            </div>
          )}

          {!error && !isLoading && results?.length === 0 && (
            <Card>
              <CardContent className="px-4 py-6 text-center">
                <Package className="w-4 h-4 text-muted-foreground mx-auto mb-2" />
                <h3 className="font-medium text-sm">No items found</h3>
                <p className="text-sm text-muted-foreground mt-1">
                  {debouncedQuery
                    ? `No results for "${debouncedQuery}"`
                    : "Start typing to search inventory"}
                </p>
              </CardContent>
            </Card>
          )}
        </div>
      </div>

      {editingItem && (
        <EditItemModal
          item={editingItem}
          open={!!editingItem}
          onOpenChange={(open) => !open && setEditingItem(null)}
        />
      )}

      <BatchEditModal
        open={batchEditOpen}
        onOpenChange={setBatchEditOpen}
        selectedItems={selectedItems}
        onComplete={handleBatchComplete}
      />

    </>
  );
}

export { SearchPage as SearchPageContent };
