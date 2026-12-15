import { useQuery, useMutation } from "@tanstack/react-query";
import { Link } from "wouter";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { ListGroup, ListRow, StatusBadge } from "@/components/ds";
import { Skeleton } from "@/components/ui/skeleton";
import { Progress } from "@/components/ui/progress";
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
import { isProjectsLocation } from "@shared/inventory/reserved-items";
import type { InventoryStats } from "./home";
import { useMemo, useState } from "react";
import { getFolderIcon } from "@/pages/inventory-app/components/inventory/add-folder-modal";
import { useIsMobile } from "@/pages/inventory-app/hooks/use-mobile";
import { useToast } from "@/hooks/use-toast";

interface LowStockItemWithContext extends Item {
  folderName: string;
  folderSlug: string;
  locationName: string;
  locationType: string;
  locationId: string;
  locationSlug: string;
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
  const [showCritical, setShowCritical] = useState(false);
  const isMobile = useIsMobile();
  const { toast } = useToast();
  
  const { data: stats, isError, isLoading, refetch, isRefetching } = useQuery<InventoryStats>({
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

  // The stats response has location IDs and slugs. Only the desktop item list needs folder names.
  const { data: allFolders } = useQuery<Folder[]>({
    queryKey: ["/api/folders/all"],
    enabled: !isMobile && !!stats?.lowStockItems?.length,
  });

  const locations = useMemo(() => stats?.locations?.filter(loc => !isProjectsLocation(loc.name)) ?? [], [stats]);
  const lowStockItems = useMemo(() => {
    const reserved = new Set(stats?.locations?.filter(loc => isProjectsLocation(loc.name)).map(loc => loc.id));
    return stats?.lowStockItems?.filter(item => !reserved.has(item.locationId ?? "")) ?? [];
  }, [stats]);

  const groupedByLocation = useMemo(() => {
    const groups: Record<string, { location: Location | undefined; items: LowStockItemWithContext[] }> = {};
    const folderMap = new Map(allFolders?.map(folder => [folder.id, folder]));
    const locationMap = new Map(locations.map(loc => [loc.id, loc]));
    for (const item of lowStockItems) {
      const folder = folderMap.get(item.folderId);
      const locationId = item.locationId || folder?.locationId || "";
      const location = locationMap.get(locationId);
      const key = locationId || "unknown";
      groups[key] ??= { location, items: [] };
      groups[key].items.push({
        ...item,
        folderName: folder?.name || "Unknown folder",
        folderSlug: item.folderSlug || folder?.slug || item.folderId,
        locationName: location?.name || "Unknown location",
        locationType: location?.type || "unknown",
        locationId,
        locationSlug: item.locationSlug || location?.slug || locationId,
      });
    }
    return groups;
  }, [lowStockItems, allFolders, locations]);

  const critical = (item: Pick<Item, "consumableStatus" | "category" | "quantity">) => item.consumableStatus === "empty" ||
    ((item.category === "device" || item.category === "equipment") && item.quantity === 0);
  const emptyCount = lowStockItems.filter(critical).length;

  const lowCount = lowStockItems.filter(i => i.consumableStatus === "low").length;

  const wireLowCount = lowStockItems.filter(i => 
    i.category === "wire" && i.lowStockLengthFt && i.wireLengthFt && 
    parseFloat(i.wireLengthFt) <= parseFloat(i.lowStockLengthFt)
  ).length;

  const handleRefresh = () => {
    refetch();
    if (!isMobile) queryClient.invalidateQueries({ queryKey: ["/api/folders/all"] });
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

  if (isLoading || !stats) {
    return (
      <div className="space-y-3 p-4 lg:p-6">
        <h1 className="font-heading text-xl font-semibold tracking-tight">Low stock</h1>
        {isError ? (
          <div role="alert" className="flex items-center justify-between gap-3 rounded-xl border border-line bg-surface px-3 py-2 text-sm">
            Couldn’t load low stock.
            <Button size="sm" variant="outline" onClick={handleRefresh} disabled={isRefetching}>Retry</Button>
          </div>
        ) : (
          <div role="status" className="space-y-2">
            <span className="sr-only">Loading low stock</span>
            {[1, 2, 3].map(i => <Skeleton key={i} className="h-14 rounded-xl" />)}
          </div>
        )}
      </div>
    );
  }

  return (
    <>
      <div className="flex-1 md:overflow-y-auto md:pb-20 lg:pb-6">
        <div className="px-4 pt-3 pb-4 lg:p-6 space-y-4 lg:space-y-6">
          <div className="flex items-start justify-between gap-4 flex-wrap">
            <div>
              <h1 className="font-heading text-xl font-semibold tracking-tight flex items-center gap-2">
                <TrendingDown className="w-4 h-4 text-warn" />
                Low stock
              </h1>
              {!isMobile && (
                <p className="text-sm text-muted-foreground mt-1">
                  Track items that need restocking across all locations
                </p>
              )}
            </div>

            <Button
              variant={isMobile ? "ghost" : "outline"}
              size="sm"
              aria-label="Refresh low stock"
              className={cn(isMobile && "size-11 p-0 text-muted-foreground")}
              onClick={handleRefresh}
              disabled={isRefetching}
              data-testid="button-refresh-stock"
            >
              <RefreshCw className={cn("w-4 h-4", !isMobile && "mr-2", isRefetching && "animate-spin")} />
              {!isMobile && "Refresh"}
            </Button>
          </div>

          {isError && <p role="alert" className="text-sm text-warn">Couldn’t refresh low stock. Showing the last known counts.</p>}

          {/* Stock Summary: one compact row of counts with small tone icons */}
          <div className="grid grid-flow-col auto-cols-fr rounded-xl bg-card divide-x divide-border/60">
            {[
              { key: "critical", label: "Critical", count: emptyCount, icon: AlertTriangle, tone: "text-danger" },
              { key: "low", label: "Low", count: lowCount, icon: Package, tone: "text-warn" },
              ...(wireLowCount > 0 ? [{ key: "wire", label: "Wire", count: wireLowCount, icon: Cable, tone: "text-brand-ink" }] : []),
              { key: "total", label: "Total", count: lowStockItems.length, icon: TrendingDown, tone: "text-muted-foreground" },
            ].map(({ key, label, count, icon: StatIcon, tone }) => (
              <div key={key} className="relative px-2 py-2 sm:px-3 lg:px-4 lg:py-3" data-testid={`card-summary-${key}`}>
                <p className="text-lg font-semibold tabular-nums leading-tight lg:text-2xl">{count}</p>
                <p className="flex items-center gap-1 text-xs text-muted-foreground">
                  <StatIcon className={cn("hidden size-3.5 min-[375px]:block", tone)} />
                  {label}
                  {key === "critical" && emptyCount > 0 && (
                    <button type="button" className="absolute inset-0 rounded-xl text-right pr-1 text-danger hover:bg-danger/5"
                      aria-label="Critical stock by location" aria-expanded={showCritical} aria-controls="critical-locations"
                      onClick={() => setShowCritical(v => !v)}><span aria-hidden>{showCritical ? '−' : '+'}</span></button>
                  )}
                </p>
              </div>
            ))}
          </div>

          <div id="critical-locations" hidden={!showCritical || !emptyCount} className="divide-y rounded-xl border bg-card">
            {Object.entries(groupedByLocation).map(([id, group]) => {
              const items = group.items.filter(critical);
              const first = items[0];
              if (!first) return null;
              const preview = <><span className="block font-medium">{first.locationName} · {items.length}</span>
                <span className="block text-muted-foreground">{items.slice(0, 3).map(i => i.name).join(", ")}{items.length > 3 && "…"}</span></>;
              return first.locationSlug ? <Link key={id} href={`/low-stock/${encodeURIComponent(first.locationSlug)}`} className="block p-3 text-sm [overflow-wrap:anywhere]">{preview}</Link>
                : <div key={id} className="p-3 text-sm">{preview}</div>;
            })}
          </div>

          {isMobile ? (
            locations.length > 0 && (
              <ListGroup>
                {locations.map(loc => {
                  const Icon = getFolderIcon(loc.type);
                  const count = groupedByLocation[loc.id]?.items.length ?? 0;
                  return (
                    <ListRow
                      key={loc.id}
                      href={`/low-stock/${encodeURIComponent(loc.slug || loc.id)}`}
                      testId={`button-location-low-stock-${loc.id}`}
                      className="gap-2.5 px-3 py-2"
                      lead={
                        <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-brand-soft text-brand-ink">
                          <Icon aria-hidden className="size-[18px]" style={loc.iconColor ? { color: loc.iconColor } : undefined} />
                        </span>
                      }
                      title={loc.name}
                      meta={`${loc.itemCount} ${loc.itemCount === 1 ? "item" : "items"}`}
                      end={count > 0
                        ? <StatusBadge tone="warn" dot={false}>{count} low</StatusBadge>
                        : <StatusBadge tone="ok">OK</StatusBadge>}
                    />
                  );
                })}
              </ListGroup>
            )
          ) : (
            <div className="grid gap-4 lg:grid-cols-3">
              {locations.map(loc => {
                const Icon = getFolderIcon(loc.type);
                const lowStockCount = groupedByLocation[loc.id]?.items.length ?? 0;
                const hasLowStock = lowStockCount > 0;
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
                            {lowStockCount}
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
          )}

          {/* Desktop only: Items Needing Attention list */}
          {!isMobile && lowStockItems.length > 0 && (
            <div className="space-y-6">
              <h2 className="text-lg font-semibold flex items-center gap-2">
                <AlertTriangle className="w-4 h-4 text-amber-500" />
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
                      <Badge variant="outline">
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
                              isCritical && "border-danger/30"
                            )}
                            data-testid={`card-low-stock-item-${item.id}`}
                          >
                            <CardContent className="p-4">
                              <div className="flex items-start gap-4">
                                <Link href={itemLink} data-testid={`link-low-stock-item-${item.id}`}>
                                  <div className="w-5 h-5 flex items-center justify-center flex-shrink-0">
                                    <Package className={cn(
                                      "w-4 h-4",
                                      isCritical ? "text-danger" : "text-warn"
                                    )} />
                                  </div>
                                </Link>

                                <Link href={itemLink} className="flex-1 min-w-0 space-y-2">
                                  <div className="flex items-start justify-between gap-2">
                                    <div className="min-w-0">
                                      <p className="font-medium break-words">{item.name}</p>
                                      <p className="text-xs text-muted-foreground flex items-center gap-1 mt-0.5">
                                        <FolderOpen className="w-3 h-3" />
                                        {item.folderName}
                                      </p>
                                      <div className="flex flex-wrap items-center gap-2 mt-1">
                                        <Badge variant="outline" className="capitalize">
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
                                            className="border-red-500 text-red-500"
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
                                        <Badge key={tag} variant="secondary">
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
                                  aria-label={`Dismiss low stock alert for ${item.name}`}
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

          {lowStockItems.length === 0 && (
            <Card>
              <CardContent className="px-4 py-6 text-center">
                <Package className="w-4 h-4 text-ok mx-auto mb-2" />
                <h3 className="font-medium text-sm">{locations.length ? "No low stock alerts" : "No stock locations yet"}</h3>
                <p className="text-sm text-muted-foreground mt-1">
                  {locations.length ? "Items that need restocking will appear here." : "Alerts will appear here when your team adds stock."}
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
