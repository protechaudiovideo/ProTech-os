import { LoadError } from '@/components/load-error';
import { useQuery, useMutation } from "@tanstack/react-query";
import { Link, useParams, useLocation } from "wouter";
import { Card, CardContent } from "@/components/ui/card";
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger, DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { Button } from "@/components/ui/button";
import { StatusBadge } from "@/components/ds";
import { Skeleton } from "@/components/ui/skeleton";
import { Progress } from "@/components/ui/progress";
import {
  Package,
  ChevronLeft,
  TrendingDown,
  FolderOpen,
  MoreHorizontal,
  X,
} from "lucide-react";
import { cn } from "@/pages/inventory-app/lib/utils";
import type { Item, Location, Folder } from "@shared/schema/inventory";
import { useMemo } from "react";
import { getFolderIcon } from "@/pages/inventory-app/components/inventory/add-folder-modal";
import { apiRequest, queryClient } from "@/pages/inventory-app/lib/queryClient";
import { useToast } from "@/hooks/use-toast";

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

  const { data: stats, isLoading: statsLoading, error: statsError, refetch: retryStats } = useQuery<{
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

  const { data: allFolders, isLoading: foldersLoading, error: foldersError, refetch: retryFolders } = useQuery<Folder[]>({
    queryKey: ["/api/folders/all"],
  });

  const { data: allLocations, isLoading: locationsLoading, error: locationsError, refetch: retryLocations } = useQuery<Location[]>({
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

  if (statsError) return <LoadError label="low stock" error={statsError} retry={() => void retryStats()} />;
  if (foldersError) return <LoadError label="folders" error={foldersError} retry={() => void retryFolders()} />;
  if (locationsError) return <LoadError label="locations" error={locationsError} retry={() => void retryLocations()} />;
  return (
    <>
      <div className="flex-1 md:overflow-y-auto md:pb-20 lg:pb-6">
        <div className="px-4 pt-3 pb-4 space-y-4">
          <div className="flex items-center gap-3">
            <Button
              variant="ghost"
              size="sm"
              className="h-8 w-8 max-md:size-11 min-h-0 p-0 touch-manipulation"
              aria-label="Back to low stock"
              data-no-edge-swipe=""
              onClick={() => navigate("/low-stock")}
              data-testid="button-back-low-stock"
            >
              <ChevronLeft className="w-4 h-4" />
            </Button>
            <div className="flex items-center gap-2 flex-1 min-w-0">
              <LocationIcon 
                className={cn(
                  "w-4 h-4 flex-shrink-0",
                  sortedItems.length > 0 ? "text-warn" : "text-ok"
                )}
                style={currentLocation?.iconColor ? { color: currentLocation.iconColor } : undefined}
              />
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
              <CardContent className="px-4 py-6 text-center">
                <Package className="w-4 h-4 text-ok mx-auto mb-2" />
                <h3 className="font-medium text-sm">All stocked up!</h3>
                <p className="text-sm text-muted-foreground mt-1">
                  No low stock items in this location
                </p>
              </CardContent>
            </Card>
          )}

          {!isLoading && sortedItems.length > 0 && (
            <div className="rounded-xl bg-card divide-y divide-border/60">
              {sortedItems.map((item) => {
                const progress = getStatusProgress(item);
                const suggestion = getRestockSuggestion(item);
                const isCritical = item.consumableStatus === "empty" || 
                  ((item.category === "device" || item.category === "equipment") && item.quantity === 0);

                const itemLink = `/location/${item.locationSlug}/${item.folderSlug}?highlight=${item.id}`;
                
                return (
                  <div 
                    key={item.id}
                    className="transition-colors cursor-pointer hover:bg-muted/50 first:rounded-t-xl last:rounded-b-xl"
                    data-testid={`card-low-stock-item-${item.id}`}
                  >
                    <div className="px-3 py-2.5">
                      <div className="flex items-start gap-2.5">
                        <Link href={itemLink} className="pt-0.5" data-testid={`link-low-stock-item-${item.id}`}>
                          <Package className={cn(
                            "w-4 h-4 flex-shrink-0",
                            isCritical ? "text-danger" : "text-warn"
                          )} />
                        </Link>

                        <Link href={itemLink} className="flex-1 min-w-0 space-y-1.5">
                          <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0">
                              <p className="font-medium text-sm break-words">{item.name}</p>
                              <p className="text-xs text-muted-foreground flex items-center gap-1">
                                <FolderOpen className="w-3 h-3" />
                                {item.folderName}
                              </p>
                            </div>
                            <div className="flex items-center gap-1 flex-shrink-0">
                              {item.category === "consumable" && item.consumableStatus && (
                                <StatusBadge tone={item.consumableStatus === "empty" ? "danger" : "warn"} className="capitalize">
                                  {item.consumableStatus}{item.sundryTrackingMode === "quantity" && item.quantity != null && ` · Qty: ${item.quantity}`}
                                </StatusBadge>
                              )}
                              {(item.category === "device" || item.category === "equipment") && (
                                <StatusBadge tone={item.quantity === 0 ? "danger" : "warn"}>
                                  Qty: {item.quantity}
                                </StatusBadge>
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

                        <DropdownMenu>
                          <DropdownMenuTrigger asChild>
                            <Button variant="ghost" size="icon" className="size-11 shrink-0" aria-label={`Options for ${item.name}`}><MoreHorizontal /></Button>
                          </DropdownMenuTrigger>
                          <DropdownMenuContent align="end">
                            <DropdownMenuItem className="min-h-11" onSelect={() => dismissMutation.mutate(item.id)}
                              disabled={dismissMutation.isPending} data-testid={`button-dismiss-${item.id}`}>
                              <X /> Dismiss alert
                            </DropdownMenuItem>
                          </DropdownMenuContent>
                        </DropdownMenu>
                      </div>
                    </div>
                  </div>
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
