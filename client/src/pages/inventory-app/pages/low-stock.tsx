import { useQuery, useMutation } from "@tanstack/react-query";
import { Link } from "wouter";
import { Card, CardContent, CardHeader, CardTitle } from "@/pages/inventory-app/components/ui/card";
import { Button } from "@/pages/inventory-app/components/ui/button";
import { Badge } from "@/pages/inventory-app/components/ui/badge";
import { Skeleton } from "@/pages/inventory-app/components/ui/skeleton";
import { Progress } from "@/pages/inventory-app/components/ui/progress";
import {
  AlertTriangle,
  Package,
  ChevronRight,
  RefreshCw,
  TrendingDown,
  FolderOpen,
  MapPin,
  X,
  Cable,
} from "lucide-react";
import { queryClient, apiRequest } from "@/pages/inventory-app/lib/queryClient";
import { cn } from "@/pages/inventory-app/lib/utils";
import type { Item, Location, Folder } from "@shared/schema/inventory";
import { useMemo } from "react";
import { getFolderIcon } from "@/pages/inventory-app/components/inventory/add-folder-modal";
import { useIsMobile } from "@/pages/inventory-app/hooks/use-mobile";
import { useToast } from "@/pages/inventory-app/hooks/use-toast";

interface LowStockItemWithContext extends Item {
  folderName: string;
  folderSlug: string;
  locationName: string;
  locationType: string;
  locationId: string;
  locationSlug: string;
}

interface LocationWithStats extends Location {
  folderCount: number;
  itemCount: number;
  lowStockCount: number;
}

const statusSeverity: Record<string, { color: string; priority: number; progress: number }> = {
  empty: { color: "bg-red-500", priority: 1, progress: 0 },
  low: { color: "bg-orange-500", priority: 2, progress: 25 },
  ordered: { color: "bg-yellow-500", priority: 3, progress: 30 },
  mid: { color: "bg-amber-500", priority: 4, progress: 50 },
  good: { color: "bg-blue-500", priority: 5, progress: 75 },
  filled: { color: "bg-emerald-500", priority: 6, progress: 100 },
};

export default function LowStockPage() {
  const isMobile = useIsMobile();
  const { toast } = useToast();
  
  const { data: stats, isLoading, refetch, isRefetching } = useQuery<{
    locations: LocationWithStats[];
    recentItems: Item[];
    lowStockItems: Item[];
  }>({
    queryKey: ["/api/stats"],
  });

  const dismissMutation = useMutation({
    mutationFn: async (itemId: string) => {
      return apiRequest("PATCH", `/api/items/${itemId}`, { lowStockDismissed: true });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/stats"] });
      toast({
        title: "Item dismissed",
        description: "This item won't appear in low stock alerts",
      });
    },
  });

  const { data: allFolders } = useQuery<Folder[]>({
    queryKey: ["/api/folders/all"],
  });

  const { data: allLocations } = useQuery<Location[]>({
    queryKey: ["/api/locations"],
  });

  const lowStockItems = stats?.lowStockItems || [];

  const itemsWithContext: LowStockItemWithContext[] = useMemo(() => {
    if (!allFolders || !allLocations) return [];
    
    const folderMap = new Map(allFolders.map(f => [f.id, f]));
    const locationMap = new Map(allLocations.map(l => [l.id, l]));
    
    return lowStockItems.map(item => {
      const folder = folderMap.get(item.folderId);
      const location = folder ? locationMap.get(folder.locationId) : undefined;
      
      return {
        ...item,
        folderName: folder?.name || "Unknown Folder",
        folderSlug: folder?.slug || folder?.id || "",
        locationName: location?.name || "Unknown Location",
        locationType: location?.type || "unknown",
        locationId: location?.id || "",
        locationSlug: location?.slug || location?.id || "",
      };
    });
  }, [lowStockItems, allFolders, allLocations]);

  const groupedByLocation = useMemo(() => {
    const groups: Record<string, { location: Location | undefined; items: LowStockItemWithContext[] }> = {};
    
    for (const item of itemsWithContext) {
      const key = item.locationId || "unknown";
      if (!groups[key]) {
        const location = allLocations?.find(l => l.id === item.locationId);
        groups[key] = { location, items: [] };
      }
      groups[key].items.push(item);
    }
    
    return groups;
  }, [itemsWithContext, allLocations]);

  const sortedItems = [...itemsWithContext].sort((a, b) => {
    const aStatus = a.consumableStatus || "empty";
    const bStatus = b.consumableStatus || "empty";
    const aPriority = statusSeverity[aStatus]?.priority || 0;
    const bPriority = statusSeverity[bStatus]?.priority || 0;
    
    if (a.category === "consumable" && b.category !== "consumable") return -1;
    if (a.category !== "consumable" && b.category === "consumable") return 1;
    
    if (a.category === "consumable" && b.category === "consumable") {
      return aPriority - bPriority;
    }
    
    return (a.quantity || 0) - (b.quantity || 0);
  });

  const emptyCount = lowStockItems.filter(i => 
    i.consumableStatus === "empty" || 
    ((i.category === "device" || i.category === "equipment") && i.quantity === 0)
  ).length;

  const lowCount = lowStockItems.filter(i => i.consumableStatus === "low").length;

  const wireLowCount = lowStockItems.filter(i => 
    i.category === "wire" && i.lowStockLengthFt && i.wireLengthFt && 
    parseFloat(i.wireLengthFt) <= parseFloat(i.lowStockLengthFt)
  ).length;

  const handleRefresh = () => {
    refetch();
    queryClient.invalidateQueries({ queryKey: ["/api/stats"] });
  };

  const getRestockSuggestion = (item: Item): string => {
    if (item.category === "consumable") {
      if (item.consumableStatus === "empty") {
        return "Urgent: Restock immediately";
      }
      if (item.consumableStatus === "low") {
        return "Order soon to avoid stockout";
      }
    }
    if ((item.category === "device" || item.category === "equipment") && item.quantity === 0) {
      return "No units available - check warehouse or order";
    }
    if (item.category === "wire" && item.lowStockLengthFt && item.wireLengthFt) {
      const length = parseFloat(item.wireLengthFt);
      if (length === 0) return "Urgent: No wire remaining - restock immediately";
      return `Low wire: ${Math.round(length)}ft remaining (threshold: ${Math.round(parseFloat(item.lowStockLengthFt))}ft)`;
    }
    return "Monitor stock levels";
  };

  const getStatusProgress = (item: Item): number => {
    if (item.category === "consumable") {
      return statusSeverity[item.consumableStatus || "empty"]?.progress || 0;
    }
    if (item.category === "wire" && item.lowStockLengthFt && item.wireLengthFt) {
      const length = parseFloat(item.wireLengthFt);
      const threshold = parseFloat(item.lowStockLengthFt);
      if (length === 0) return 0;
      const ratio = length / threshold;
      if (ratio <= 0.25) return 10;
      if (ratio <= 0.5) return 25;
      if (ratio <= 0.75) return 40;
      return 50;
    }
    if (item.quantity === 0) return 0;
    if (item.quantity && item.quantity < 3) return 25;
    if (item.quantity && item.quantity < 5) return 50;
    return 75;
  };

  return (
    <>
      <div className="flex-1 overflow-y-auto pb-20 lg:pb-6">
        <div className="p-4 lg:p-6 space-y-4 lg:space-y-6">
          <div className="flex items-start justify-between gap-4 flex-wrap">
            <div>
              <h1 className="font-heading text-2xl font-semibold tracking-tight flex items-center gap-2">
                <TrendingDown className="w-5 h-5 lg:w-6 lg:h-6 text-amber-500" />
                Low Stock
              </h1>
              {!isMobile && (
                <p className="text-sm text-muted-foreground mt-1">
                  Track items that need restocking across all locations
                </p>
              )}
            </div>

            <Button
              variant="outline"
              size={isMobile ? "sm" : "default"}
              onClick={handleRefresh}
              disabled={isRefetching}
              data-testid="button-refresh-stock"
            >
              <RefreshCw className={cn("w-4 h-4", !isMobile && "mr-2", isRefetching && "animate-spin")} />
              {!isMobile && "Refresh"}
            </Button>
          </div>

          {/* Stock Summary - Compact single row on mobile */}
          <div className={cn(
            "grid gap-2 lg:gap-4",
            isMobile ? "grid-cols-3" : "md:grid-cols-3"
          )}>
            <div 
              className={cn(
                "rounded-md border border-red-500/20 p-2 lg:p-4",
                isMobile ? "bg-red-500/5" : ""
              )}
              data-testid="card-summary-critical"
            >
              <div className={cn(
                "flex items-center",
                isMobile ? "flex-col text-center gap-1" : "gap-3"
              )}>
                <div className={cn(
                  "rounded-md bg-red-500/10 flex items-center justify-center flex-shrink-0",
                  isMobile ? "w-8 h-8" : "w-10 h-10"
                )}>
                  <AlertTriangle className={cn(
                    "text-red-500",
                    isMobile ? "w-4 h-4" : "w-5 h-5"
                  )} />
                </div>
                <div>
                  <p className={cn(
                    "font-bold",
                    isMobile ? "text-lg" : "text-2xl"
                  )}>{emptyCount}</p>
                  <p className={cn(
                    "text-muted-foreground",
                    isMobile ? "text-xs" : "text-sm"
                  )}>Critical</p>
                </div>
              </div>
            </div>

            <div 
              className={cn(
                "rounded-md border border-orange-500/20 p-2 lg:p-4",
                isMobile ? "bg-orange-500/5" : ""
              )}
              data-testid="card-summary-low"
            >
              <div className={cn(
                "flex items-center",
                isMobile ? "flex-col text-center gap-1" : "gap-3"
              )}>
                <div className={cn(
                  "rounded-md bg-orange-500/10 flex items-center justify-center flex-shrink-0",
                  isMobile ? "w-8 h-8" : "w-10 h-10"
                )}>
                  <Package className={cn(
                    "text-orange-500",
                    isMobile ? "w-4 h-4" : "w-5 h-5"
                  )} />
                </div>
                <div>
                  <p className={cn(
                    "font-bold",
                    isMobile ? "text-lg" : "text-2xl"
                  )}>{lowCount}</p>
                  <p className={cn(
                    "text-muted-foreground",
                    isMobile ? "text-xs" : "text-sm"
                  )}>Low</p>
                </div>
              </div>
            </div>

            {wireLowCount > 0 && (
              <div 
                className={cn(
                  "rounded-md border border-blue-500/20 p-2 lg:p-4",
                  isMobile ? "bg-blue-500/5" : ""
                )}
                data-testid="card-summary-wire"
              >
                <div className={cn(
                  "flex items-center",
                  isMobile ? "flex-col text-center gap-1" : "gap-3"
                )}>
                  <div className={cn(
                    "rounded-md bg-blue-500/10 flex items-center justify-center flex-shrink-0",
                    isMobile ? "w-8 h-8" : "w-10 h-10"
                  )}>
                    <Cable className={cn(
                      "text-blue-500",
                      isMobile ? "w-4 h-4" : "w-5 h-5"
                    )} />
                  </div>
                  <div>
                    <p className={cn(
                      "font-bold",
                      isMobile ? "text-lg" : "text-2xl"
                    )}>{wireLowCount}</p>
                    <p className={cn(
                      "text-muted-foreground",
                      isMobile ? "text-xs" : "text-sm"
                    )}>Wire</p>
                  </div>
                </div>
              </div>
            )}

            <div 
              className={cn(
                "rounded-md border border-amber-500/20 p-2 lg:p-4",
                isMobile ? "bg-amber-500/5" : ""
              )}
              data-testid="card-summary-total"
            >
              <div className={cn(
                "flex items-center",
                isMobile ? "flex-col text-center gap-1" : "gap-3"
              )}>
                <div className={cn(
                  "rounded-md bg-amber-500/10 flex items-center justify-center flex-shrink-0",
                  isMobile ? "w-8 h-8" : "w-10 h-10"
                )}>
                  <TrendingDown className={cn(
                    "text-amber-500",
                    isMobile ? "w-4 h-4" : "w-5 h-5"
                  )} />
                </div>
                <div>
                  <p className={cn(
                    "font-bold",
                    isMobile ? "text-lg" : "text-2xl"
                  )}>{lowStockItems.length}</p>
                  <p className={cn(
                    "text-muted-foreground",
                    isMobile ? "text-xs" : "text-sm"
                  )}>Total</p>
                </div>
              </div>
            </div>
          </div>

          {/* Location Buttons - on mobile, these are the main navigation */}
          <div className="space-y-2">
            {isMobile && (
              <p className="text-sm text-muted-foreground">Tap a location to see items:</p>
            )}
            <div className={cn(
              "grid gap-2 lg:gap-4",
              isMobile ? "grid-cols-1" : "lg:grid-cols-3"
            )}>
              {stats?.locations.map((loc) => {
                const Icon = getFolderIcon(loc.type);
                const hasLowStock = loc.lowStockCount > 0;
                const lowStockForLocation = groupedByLocation[loc.id]?.items.length || 0;
                
                if (isMobile) {
                  return (
                    <Link 
                      key={loc.id} 
                      href={`/low-stock/${loc.slug || loc.id}`}
                      data-testid={`button-location-low-stock-${loc.id}`}
                    >
                      <div className={cn(
                        "flex items-center justify-between gap-3 p-3 rounded-md border transition-colors hover-elevate",
                        hasLowStock 
                          ? "border-amber-500/30 bg-amber-500/5" 
                          : "border-border bg-muted/30"
                      )}>
                        <div className="flex items-center gap-3">
                          <div className={cn(
                            "w-10 h-10 rounded-md flex items-center justify-center",
                            hasLowStock ? "bg-amber-500/10" : "bg-muted"
                          )}>
                            <Icon 
                              className="w-5 h-5" 
                              style={loc.iconColor ? { color: loc.iconColor } : undefined} 
                            />
                          </div>
                          <div>
                            <p className="font-medium">{loc.name}</p>
                            <p className="text-xs text-muted-foreground">
                              {loc.itemCount} total items
                            </p>
                          </div>
                        </div>
                        <div className="flex items-center gap-2">
                          {hasLowStock ? (
                            <Badge variant="destructive" className="gap-1">
                              <AlertTriangle className="w-3 h-3" />
                              {lowStockForLocation}
                            </Badge>
                          ) : (
                            <Badge variant="outline" className="text-emerald-600 border-emerald-500/30">
                              OK
                            </Badge>
                          )}
                          <ChevronRight className="w-4 h-4 text-muted-foreground" />
                        </div>
                      </div>
                    </Link>
                  );
                }
                
                return (
                  <Card 
                    key={loc.id} 
                    className={cn(hasLowStock && "border-amber-500/30")}
                    data-testid={`card-location-summary-${loc.id}`}
                  >
                    <CardHeader className="pb-2">
                      <CardTitle className="text-base flex items-center justify-between gap-2">
                        <span className="flex items-center gap-2">
                          <Icon className="w-4 h-4" style={loc.iconColor ? { color: loc.iconColor } : undefined} />
                          {loc.name}
                        </span>
                        {hasLowStock && (
                          <Badge variant="destructive" className="gap-1">
                            <AlertTriangle className="w-3 h-3" />
                            {loc.lowStockCount}
                          </Badge>
                        )}
                      </CardTitle>
                    </CardHeader>
                    <CardContent className="pb-4">
                      <div className="flex items-center justify-between text-sm text-muted-foreground">
                        <span>{loc.itemCount} total items</span>
                        <Link href={`/location/${loc.slug || loc.id}`} data-testid={`link-view-location-${loc.id}`}>
                          <span className="text-primary hover:underline cursor-pointer flex items-center gap-1">
                            View
                            <ChevronRight className="w-3 h-3" />
                          </span>
                        </Link>
                      </div>
                    </CardContent>
                  </Card>
                );
              })}
            </div>
          </div>

          {isLoading && (
            <div className="space-y-3">
              {[1, 2, 3, 4, 5].map((i) => (
                <Skeleton key={i} className="h-24" />
              ))}
            </div>
          )}

          {/* Desktop only: Items Needing Attention list */}
          {!isLoading && !isMobile && sortedItems.length > 0 && (
            <div className="space-y-6">
              <h2 className="text-lg font-semibold flex items-center gap-2">
                <AlertTriangle className="w-5 h-5 text-amber-500" />
                Items Needing Attention
              </h2>

              {Object.entries(groupedByLocation).map(([locationId, { location, items }]) => {
                const LocationIcon = location?.type 
                  ? getFolderIcon(location.type) 
                  : MapPin;

                const sortedLocationItems = [...items].sort((a, b) => {
                  const aStatus = a.consumableStatus || "empty";
                  const bStatus = b.consumableStatus || "empty";
                  const aPriority = statusSeverity[aStatus]?.priority || 0;
                  const bPriority = statusSeverity[bStatus]?.priority || 0;
                  
                  if (a.category === "consumable" && b.category !== "consumable") return -1;
                  if (a.category !== "consumable" && b.category === "consumable") return 1;
                  
                  if (a.category === "consumable" && b.category === "consumable") {
                    return aPriority - bPriority;
                  }
                  
                  return (a.quantity || 0) - (b.quantity || 0);
                });

                return (
                  <div key={locationId} className="space-y-3" data-testid={`section-location-${location?.type || 'unknown'}`}>
                    <div className="flex items-center gap-2 text-sm font-medium text-muted-foreground">
                      <LocationIcon className="w-4 h-4" style={location?.iconColor ? { color: location.iconColor } : undefined} />
                      <span>{location?.name || "Unknown Location"}</span>
                      <Badge variant="outline" className="text-xs">
                        {items.length} {items.length === 1 ? "item" : "items"}
                      </Badge>
                    </div>

                    <div className="space-y-3 pl-6">
                      {sortedLocationItems.map((item) => {
                        const progress = getStatusProgress(item);
                        const suggestion = getRestockSuggestion(item);
                        const isCritical = item.consumableStatus === "empty" || 
                          ((item.category === "device" || item.category === "equipment") && item.quantity === 0) ||
                          (item.category === "wire" && item.wireLengthFt !== null && parseFloat(item.wireLengthFt) === 0);

                        const itemLink = `/location/${item.locationSlug}/${item.folderSlug}?highlight=${item.id}`;
                        
                        return (
                          <Card 
                            key={item.id}
                            className={cn(
                              "hover-elevate transition-all cursor-pointer",
                              isCritical && "border-red-500/30 bg-red-500/5"
                            )}
                            data-testid={`card-low-stock-item-${item.id}`}
                          >
                            <CardContent className="p-4">
                              <div className="flex items-start gap-4">
                                <Link href={itemLink} data-testid={`link-low-stock-item-${item.id}`}>
                                  <div className={cn(
                                    "w-10 h-10 rounded-md flex items-center justify-center flex-shrink-0",
                                    isCritical ? "bg-red-500/10" : "bg-amber-500/10"
                                  )}>
                                    <Package className={cn(
                                      "w-5 h-5",
                                      isCritical ? "text-red-500" : "text-amber-500"
                                    )} />
                                  </div>
                                </Link>

                                <Link href={itemLink} className="flex-1 min-w-0 space-y-2">
                                  <div className="flex items-start justify-between gap-2">
                                    <div className="min-w-0">
                                      <p className="font-medium truncate">{item.name}</p>
                                      <p className="text-xs text-muted-foreground flex items-center gap-1 mt-0.5">
                                        <FolderOpen className="w-3 h-3" />
                                        {item.folderName}
                                      </p>
                                      <div className="flex flex-wrap items-center gap-2 mt-1">
                                        <Badge variant="outline" className="text-xs capitalize">
                                          {item.category}
                                        </Badge>
                                        {item.category === "consumable" && item.consumableStatus && (
                                          <Badge 
                                            variant="outline" 
                                            className={cn(
                                              "text-xs capitalize",
                                              item.consumableStatus === "empty" && "border-red-500 text-red-500",
                                              item.consumableStatus === "low" && "border-orange-500 text-orange-500"
                                            )}
                                          >
                                            {item.consumableStatus}
                                          </Badge>
                                        )}
                                        {(item.category === "device" || item.category === "equipment") && (
                                          <Badge 
                                            variant="outline" 
                                            className="text-xs border-red-500 text-red-500"
                                          >
                                            Qty: {item.quantity}
                                          </Badge>
                                        )}
                                        {item.category === "wire" && item.wireLengthFt !== null && (
                                          <Badge 
                                            variant="outline" 
                                            className={cn(
                                              "text-xs",
                                              parseFloat(item.wireLengthFt) === 0 
                                                ? "border-red-500 text-red-500" 
                                                : "border-blue-500 text-blue-500"
                                            )}
                                          >
                                            {Math.round(parseFloat(item.wireLengthFt))}ft / {item.lowStockLengthFt ? `${Math.round(parseFloat(item.lowStockLengthFt))}ft` : "?"}
                                          </Badge>
                                        )}
                                      </div>
                                    </div>
                                  </div>

                                  <div className="space-y-1">
                                    <div className="flex items-center gap-2">
                                      <Progress value={progress} className="h-2 flex-1" />
                                      <span className="text-xs text-muted-foreground w-8">{progress}%</span>
                                    </div>
                                    <p className="text-xs text-muted-foreground flex items-center gap-1">
                                      <TrendingDown className="w-3 h-3" />
                                      {suggestion}
                                    </p>
                                  </div>

                                  {item.tags && item.tags.length > 0 && (
                                    <div className="flex flex-wrap gap-1">
                                      {item.tags.slice(0, 3).map((tag) => (
                                        <Badge key={tag} variant="secondary" className="text-xs">
                                          {tag}
                                        </Badge>
                                      ))}
                                    </div>
                                  )}
                                </Link>

                                <Button
                                  variant="ghost"
                                  size="sm"
                                  className="h-8 w-8 min-h-0 p-0 flex-shrink-0 text-muted-foreground hover:text-foreground"
                                  onClick={(e) => {
                                    e.preventDefault();
                                    e.stopPropagation();
                                    dismissMutation.mutate(item.id);
                                  }}
                                  disabled={dismissMutation.isPending}
                                  data-testid={`button-dismiss-${item.id}`}
                                >
                                  <X className="w-4 h-4" />
                                </Button>
                              </div>
                            </CardContent>
                          </Card>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {!isLoading && sortedItems.length === 0 && (
            <Card>
              <CardContent className="p-8 text-center">
                <div className="w-16 h-16 rounded-full bg-emerald-500/10 mx-auto flex items-center justify-center mb-4">
                  <Package className="w-8 h-8 text-emerald-500" />
                </div>
                <h3 className="font-medium text-lg">All stocked up!</h3>
                <p className="text-sm text-muted-foreground mt-1">
                  No items are currently low on stock
                </p>
              </CardContent>
            </Card>
          )}
        </div>
      </div>
    </>
  );
}

export { LowStockPage as LowStockPageContent };
