import { useQuery, useMutation } from "@tanstack/react-query";
import { Link, useParams, useLocation } from "wouter";
import { Card, CardContent } from "@/pages/inventory-app/components/ui/card";
import { Button } from "@/pages/inventory-app/components/ui/button";
import { Badge } from "@/pages/inventory-app/components/ui/badge";
import { Skeleton } from "@/pages/inventory-app/components/ui/skeleton";
import { Progress } from "@/pages/inventory-app/components/ui/progress";
import {
  Package,
  ChevronLeft,
  TrendingDown,
  FolderOpen,
  X,
} from "lucide-react";
import { cn } from "@/pages/inventory-app/lib/utils";
import type { Item, Location, Folder } from "@shared/schema/inventory";
import { useMemo } from "react";
import { getFolderIcon } from "@/pages/inventory-app/components/inventory/add-folder-modal";
import { apiRequest, queryClient } from "@/pages/inventory-app/lib/queryClient";
import { useToast } from "@/pages/inventory-app/hooks/use-toast";

interface LowStockItemWithContext extends Item {
  folderName: string;
  folderSlug: string;
  locationName: string;
  locationType: string;
  locationId: string;
  locationSlug: string;
}

const statusSeverity: Record<string, { priority: number; progress: number }> = {
  empty: { priority: 1, progress: 0 },
  low: { priority: 2, progress: 25 },
  ordered: { priority: 3, progress: 30 },
  mid: { priority: 4, progress: 50 },
  good: { priority: 5, progress: 75 },
  filled: { priority: 6, progress: 100 },
};

export default function LowStockLocationPage() {
  const params = useParams<{ locationSlug: string }>();
  const [, navigate] = useLocation();
  const locationSlug = params.locationSlug;
  const { toast } = useToast();

  const { data: stats, isLoading: statsLoading } = useQuery<{
    locations: Location[];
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

  const { data: allFolders, isLoading: foldersLoading } = useQuery<Folder[]>({
    queryKey: ["/api/folders/all"],
  });

  const { data: allLocations, isLoading: locationsLoading } = useQuery<Location[]>({
    queryKey: ["/api/locations"],
  });

  const isLoading = statsLoading || foldersLoading || locationsLoading;

  const currentLocation = useMemo(() => {
    return allLocations?.find(l => l.slug === locationSlug || l.id === locationSlug);
  }, [allLocations, locationSlug]);

  const lowStockItems = stats?.lowStockItems || [];

  const itemsWithContext: LowStockItemWithContext[] = useMemo(() => {
    if (!allFolders || !allLocations || !currentLocation) return [];
    
    const folderMap = new Map(allFolders.map(f => [f.id, f]));
    const locationMap = new Map(allLocations.map(l => [l.id, l]));
    
    return lowStockItems
      .filter(item => {
        const folder = folderMap.get(item.folderId);
        return folder?.locationId === currentLocation.id;
      })
      .map(item => {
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
  }, [lowStockItems, allFolders, allLocations, currentLocation]);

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
      return "No units available";
    }
    return "Monitor stock levels";
  };

  const getStatusProgress = (item: Item): number => {
    if (item.category === "consumable") {
      return statusSeverity[item.consumableStatus || "empty"]?.progress || 0;
    }
    if (item.quantity === 0) return 0;
    if (item.quantity && item.quantity < 3) return 25;
    if (item.quantity && item.quantity < 5) return 50;
    return 75;
  };

  const LocationIcon = currentLocation?.type 
    ? getFolderIcon(currentLocation.type) 
    : Package;

  return (
    <>
      <div className="flex-1 overflow-y-auto pb-20 lg:pb-6">
        <div className="p-4 space-y-4">
          <div className="flex items-center gap-3">
            <Button
              variant="ghost"
              size="sm"
              className="h-8 w-8 min-h-0 p-0"
              onClick={() => navigate("/low-stock")}
              data-testid="button-back-low-stock"
            >
              <ChevronLeft className="w-5 h-5" />
            </Button>
            <div className="flex items-center gap-2 flex-1 min-w-0">
              <div className={cn(
                "w-8 h-8 rounded-md flex items-center justify-center flex-shrink-0",
                sortedItems.length > 0 ? "bg-amber-500/10" : "bg-emerald-500/10"
              )}>
                <LocationIcon 
                  className={cn(
                    "w-4 h-4",
                    sortedItems.length > 0 ? "text-amber-500" : "text-emerald-500"
                  )}
                  style={currentLocation?.iconColor ? { color: currentLocation.iconColor } : undefined}
                />
              </div>
              <div className="min-w-0">
                <h1 className="font-semibold truncate">
                  {currentLocation?.name || "Location"}
                </h1>
                <p className="text-xs text-muted-foreground">
                  {sortedItems.length} item{sortedItems.length !== 1 ? "s" : ""} need attention
                </p>
              </div>
            </div>
          </div>

          {isLoading && (
            <div className="space-y-3">
              {[1, 2, 3].map((i) => (
                <Skeleton key={i} className="h-20" />
              ))}
            </div>
          )}

          {!isLoading && sortedItems.length === 0 && (
            <Card>
              <CardContent className="p-6 text-center">
                <div className="w-12 h-12 rounded-full bg-emerald-500/10 mx-auto flex items-center justify-center mb-3">
                  <Package className="w-6 h-6 text-emerald-500" />
                </div>
                <h3 className="font-medium">All stocked up!</h3>
                <p className="text-sm text-muted-foreground mt-1">
                  No low stock items in this location
                </p>
              </CardContent>
            </Card>
          )}

          {!isLoading && sortedItems.length > 0 && (
            <div className="space-y-2">
              {sortedItems.map((item) => {
                const progress = getStatusProgress(item);
                const suggestion = getRestockSuggestion(item);
                const isCritical = item.consumableStatus === "empty" || 
                  ((item.category === "device" || item.category === "equipment") && item.quantity === 0);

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
                    <CardContent className="p-3">
                      <div className="flex items-start gap-3">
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

                        <Link href={itemLink} className="flex-1 min-w-0 space-y-1.5">
                          <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0">
                              <p className="font-medium text-sm truncate">{item.name}</p>
                              <p className="text-xs text-muted-foreground flex items-center gap-1">
                                <FolderOpen className="w-3 h-3" />
                                {item.folderName}
                              </p>
                            </div>
                            <div className="flex items-center gap-1 flex-shrink-0">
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
                            </div>
                          </div>

                          <div className="flex items-center gap-2">
                            <Progress value={progress} className="h-1.5 flex-1" />
                            <span className="text-xs text-muted-foreground">{progress}%</span>
                          </div>
                          
                          <p className="text-xs text-muted-foreground flex items-center gap-1">
                            <TrendingDown className="w-3 h-3" />
                            {suggestion}
                          </p>
                        </Link>

                        <Button
                          variant="ghost"
                          size="sm"
                          className="h-7 w-7 min-h-0 p-0 flex-shrink-0 text-muted-foreground hover:text-foreground"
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
          )}
        </div>
      </div>
    </>
  );
}

export { LowStockLocationPage as LowStockLocationPageContent };
