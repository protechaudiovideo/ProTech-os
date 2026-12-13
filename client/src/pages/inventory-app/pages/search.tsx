import { useState, useEffect, useMemo, useCallback, memo } from "react";
import { useQuery } from "@tanstack/react-query";
import { useAddItem } from "@/pages/inventory-app/lib/add-item-context";
import { ItemRow } from "@/pages/inventory-app/components/inventory/item-row";
import { GroupedItemRow } from "@/pages/inventory-app/components/inventory/grouped-item-row";
import { ReservedItemRow } from "@/pages/inventory-app/components/inventory/reserved-item-row";
import { EditItemModal } from "@/pages/inventory-app/components/inventory/edit-item-modal";
import { BatchEditModal } from "@/pages/inventory-app/components/inventory/batch-edit-modal";
import { Input } from "@/pages/inventory-app/components/ui/input";
import { Button } from "@/pages/inventory-app/components/ui/button";
import { Badge } from "@/pages/inventory-app/components/ui/badge";
import { Card, CardContent } from "@/pages/inventory-app/components/ui/card";
import { Skeleton } from "@/pages/inventory-app/components/ui/skeleton";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/pages/inventory-app/components/ui/select";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "@/pages/inventory-app/components/ui/sheet";
import {
  Search,
  Filter,
  X,
  Package,
  SortAsc,
  SortDesc,
} from "lucide-react";
import { cn } from "@/pages/inventory-app/lib/utils";
import type { Item, ItemCategory, ConsumableStatus, Location } from "@shared/schema/inventory";
import { Link, useLocation } from "wouter";
import { MapPin, Folder, ChevronRight } from "lucide-react";
import { useLock } from "@/pages/inventory-app/lib/edit-mode";
import { useSelection } from "@/pages/inventory-app/lib/selection-context";
import { useAddAction } from "@/pages/inventory-app/lib/add-action-context";
import type { ItemWithReservation } from "@shared/inventory/reserved-items";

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

// Memoized wrapper for ungrouped item - receives selectMode as prop, never calls useLock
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
  const handleClick = useCallback((e: React.MouseEvent) => {
    if (!selectMode) {
      const target = e.target as HTMLElement;
      const isInteractiveElement = target.closest('button') || target.closest('input') || target.closest('[data-interactive]');
      if (!isInteractiveElement) {
        onNavigate(`/location/${locationSlug}/${folderSlug}?highlight=${item.id}`);
      }
    }
  }, [selectMode, locationSlug, folderSlug, item.id, onNavigate]);
  
  const handleSelectChange = useCallback(() => {
    onToggleSelection(item.id);
  }, [onToggleSelection, item.id]);

  if (item.isReserved) {
    return <ReservedItemRow item={item} />;
  }
  
  return (
    <div onClick={handleClick} className="cursor-pointer">
      <ItemRow 
        item={item} 
        onEdit={onEdit}
        selectable={selectMode}
        selected={isItemSelected}
        onSelectChange={handleSelectChange}
      />
    </div>
  );
});

// Memoized wrapper for grouped items - receives selectMode as prop, never calls useLock
const SearchGroupedRow = memo(function SearchGroupedRow({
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

  const reservedItems = items.filter((item) => item.isReserved);
  const availableItems = items.filter((item) => !item.isReserved);
  
  return (
    <div className="space-y-1">
      {availableItems.length > 0 && (
        <div className="rounded-lg border border-dashed border-muted-foreground/30 p-1">
          <GroupedItemRow
            groupName={groupName}
            groupId={items.find((item) => !item.isReserved)?.groupId || undefined}
            folderId={folderId}
            items={availableItems}
            onEdit={onEdit}
            onItemClick={handleItemClick}
            selectable={selectMode}
            selectedIds={selectedIds}
            onSelectChange={onToggleSelection}
            hideDragHandle={true}
            defaultExpanded={true}
          />
        </div>
      )}
      {reservedItems.map((item) => (
        <ReservedItemRow key={item.id} item={item} compact />
      ))}
    </div>
  );
});

export default function SearchPage() {
  const { isLocked } = useLock();
  const { selectedIds, toggleSelection, clearSelection, isSelected } = useSelection();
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
  
  // Selection mode is active when edit mode is active (unlocked)
  const selectMode = !isLocked;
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

  // Clear selections when locking (exiting edit mode)
  useEffect(() => {
    if (isLocked) {
      clearSelection();
    }
  }, [isLocked, clearSelection]);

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
  
  const { data: results, isLoading } = useQuery<ItemWithContext[]>({
    queryKey: ["/api/items/search", searchFilters],
    enabled: location !== "",
  });

  // Group results by location, then by folder, pre-compute grouped/ungrouped items
  // Memoized to prevent recomputation during animations
  const groupedResults = useMemo<GroupedResults[]>(() => {
    if (!results) return [];
    
    const locationMap = new Map<string, GroupedResults>();
    
    results.forEach((item) => {
      if (!locationMap.has(item.locationId)) {
        locationMap.set(item.locationId, {
          locationId: item.locationId,
          locationName: item.locationName,
          locationSlug: item.locationSlug,
          folders: [],
        });
      }
      
      const location = locationMap.get(item.locationId)!;
      let folder = location.folders.find((f) => f.folderId === item.folderId);
      
      if (!folder) {
        folder = {
          folderId: item.folderId,
          folderName: item.folderName,
          folderSlug: item.folderSlug,
          groupedItems: new Map(),
          ungroupedItems: [],
          availableQuantity: 0,
          reservedQuantity: 0,
        };
        location.folders.push(folder);
      }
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
    for (const item of results) {
      if (item.isReserved && item.originFolderId) {
        const origin = foldersById.get(item.originFolderId);
        if (origin) origin.reservedQuantity += item.reservedQuantity ?? 0;
      }
    }
    
    return Array.from(locationMap.values());
  }, [results]);

  const clearFilters = () => {
    setCategory("all");
    setLocation("all");
    setSortBy("name");
    setSortOrder("asc");
  };

  const hasFilters = category !== "all" || location !== "all";

  // Memoize selected items to prevent recomputation during animations
  const selectedItems = useMemo(() => {
    return results?.filter((item) => selectedIds.has(item.id)) || [];
  }, [results, selectedIds]);

  const handleBatchComplete = () => {
    clearSelection();
  };

  return (
    <>
      <div className="flex-1 overflow-y-auto pb-20 lg:pb-6">
        <div className="p-4 lg:p-6 space-y-4">
          {/* Search Header */}
          <div className="space-y-4">
            <div className="flex items-center justify-between gap-2">
              <h1 className="font-heading text-2xl font-semibold tracking-tight">Search Inventory</h1>
            </div>

            <div className="flex justify-end gap-2">
              <div className="relative hidden flex-1 items-center lg:flex">
                <Search className="absolute left-3 w-4 h-4 text-muted-foreground pointer-events-none" />
                <Input
                  type="text"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Search items, tags, locations..."
                  className="pl-10 pr-10 h-10 w-full"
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
                  <Button variant="outline" size="icon" className="h-10 w-10 relative" data-testid="button-filters">
                    <Filter className="w-4 h-4" />
                    {hasFilters && (
                      <span className="absolute -top-1 -right-1 w-3 h-3 bg-primary rounded-full" />
                    )}
                  </Button>
                </SheetTrigger>
                <SheetContent side="right" className="w-80">
                  <SheetHeader>
                    <SheetTitle>Filters & Sort</SheetTitle>
                  </SheetHeader>
                  <div className="space-y-6 mt-6">
                    <div className="space-y-2">
                      <label className="text-sm font-medium">Category</label>
                      <Select value={category} onValueChange={(v) => setCategory(v as ItemCategory | "all")}>
                        <SelectTrigger data-testid="select-filter-category">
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
                        <SelectTrigger data-testid="select-filter-location">
                          <SelectValue placeholder="All locations" />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="all">All locations</SelectItem>
                          {locations
                            .filter((item) => item.name !== "Projects")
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
                        <SelectTrigger data-testid="select-sort-by">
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
          {isLoading && (
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3">
              {[1, 2, 3, 4, 5, 6].map((i) => (
                <Skeleton key={i} className="h-32" />
              ))}
            </div>
          )}

          {!isLoading && results && results.length > 0 && (
            <div className="space-y-4">
              <p className="text-sm text-muted-foreground">
                {results.length} {results.length === 1 ? "result" : "results"} in {groupedResults.length} {groupedResults.length === 1 ? "location" : "locations"}
              </p>
              
              {groupedResults.map((locationGroup) => (
                <div 
                  key={locationGroup.locationId} 
                  className="space-y-2"
                  style={{ contentVisibility: 'auto', containIntrinsicSize: 'auto 200px' }}
                >
                  {/* Location Header */}
                  <Link href={`/location/${locationGroup.locationSlug}`}>
                    <div className="flex items-center gap-2 py-2 text-sm font-medium text-primary cursor-pointer hover-elevate rounded-md px-2 -mx-2">
                      <MapPin className="w-4 h-4" />
                      <span>{locationGroup.locationName}</span>
                      <ChevronRight className="w-4 h-4 ml-auto" />
                    </div>
                  </Link>
                  
                  {/* Folders within location */}
                  <div className="space-y-3 pl-2 border-l-2 border-muted ml-2">
                    {locationGroup.folders.map((folderGroup) => (
                      <div key={folderGroup.folderId} className="space-y-1">
                        {/* Folder Header */}
                        <Link href={`/location/${locationGroup.locationSlug}/${folderGroup.folderSlug}`}>
                          <div className="flex items-center gap-2 py-1.5 text-sm text-muted-foreground cursor-pointer hover-elevate rounded-md px-2 -mx-2">
                            <Folder className="w-3.5 h-3.5" />
                            <span>{folderGroup.folderName}</span>
                            <Badge variant="secondary" className="ml-auto text-xs">
                              {folderGroup.reservedQuantity > 0
                                ? `${folderGroup.availableQuantity} available, ${folderGroup.reservedQuantity} reserved`
                                : folderGroup.groupedItems.size + folderGroup.ungroupedItems.length}
                            </Badge>
                          </div>
                        </Link>
                        
                        {/* Items within folder - using memoized wrapper components */}
                        <div className="space-y-1">
                          {/* Render groups first */}
                          {Array.from(folderGroup.groupedItems.entries()).map(([groupName, items]) => (
                            <SearchGroupedRow
                              key={`group-${groupName}`}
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
            </div>
          )}

          {!isLoading && (!results || results.length === 0) && (
            <Card>
              <CardContent className="p-8 text-center">
                <div className="w-16 h-16 rounded-full bg-muted mx-auto flex items-center justify-center mb-4">
                  <Package className="w-8 h-8 text-muted-foreground" />
                </div>
                <h3 className="font-medium text-lg">No items found</h3>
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
