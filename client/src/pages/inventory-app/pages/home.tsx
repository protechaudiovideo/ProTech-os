import { useQuery } from "@tanstack/react-query";
import { Link } from "wouter";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { StatusBadge } from "@/components/ds";
import {
  ChevronRight,
  AlertTriangle,
  Folder,
  Package,
} from "lucide-react";
import type { Location, Item } from "@shared/schema/inventory";
import { getFolderIcon } from "@/pages/inventory-app/components/inventory/add-folder-modal";
import { useIsMobile } from "@/pages/inventory-app/hooks/use-mobile";

interface LocationWithStats extends Location {
  folderCount: number;
  itemCount: number;
  lowStockCount: number;
}

interface ItemWithLocation extends Item {
  locationId: string | null;
}

export default function HomePage() {
  const isMobile = useIsMobile();
  
  const { data: stats, isLoading } = useQuery<{
    locations: LocationWithStats[];
    recentItems: ItemWithLocation[];
    lowStockItems: ItemWithLocation[];
  }>({
    queryKey: ["/api/stats"],
  });

  return (
    <>
      <div className="flex-1 md:overflow-y-auto md:pb-20 lg:pb-6">
        <div className="px-4 pt-3 pb-4 lg:p-6 space-y-5">
          {/* Header */}
          <div>
            <h1 className="font-heading text-xl font-semibold tracking-tight">Dashboard</h1>
            <p className="text-sm text-muted-foreground mt-0.5">
              Overview of your inventory across all locations
            </p>
          </div>

          {/* Location Cards */}
          <div className={isMobile ? "rounded-xl bg-card divide-y divide-border/60" : "grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3"}>
            {isLoading ? (
              <>
                <Skeleton className={isMobile ? "h-11" : "h-32"} />
                <Skeleton className={isMobile ? "h-11" : "h-32"} />
                <Skeleton className={isMobile ? "h-11" : "h-32"} />
              </>
            ) : (
              stats?.locations.map((loc) => {
                const Icon = getFolderIcon(loc.type);

                if (isMobile) {
                  return (
                    <Link key={loc.id} href={`/location/${loc.slug || loc.id}`}>
                      <div 
                        className="flex items-center justify-between gap-3 px-3 py-2 min-h-[48px] cursor-pointer transition-colors hover:bg-muted/50 active:bg-muted/70"
                        data-testid={`card-location-${loc.id}`}
                      >
                        <div className="flex items-center gap-2.5 min-w-0">
                          <Icon className="w-4 h-4 text-primary flex-shrink-0" style={loc.iconColor ? { color: loc.iconColor } : undefined} />
                          <div className="min-w-0">
                            <h3 className="text-sm font-medium">{loc.name}</h3>
                            <p className="text-xs text-muted-foreground">
                              {loc.folderCount} folders · {loc.itemCount} items
                            </p>
                          </div>
                        </div>
                        <ChevronRight className="w-4 h-4 text-muted-foreground/70 flex-shrink-0" />
                      </div>
                    </Link>
                  );
                }

                return (
                  <Link key={loc.id} href={`/location/${loc.slug || loc.id}`}>
                    <Card className="hover-elevate cursor-pointer transition-all h-full" data-testid={`card-location-${loc.id}`}>
                      <CardContent className="p-4 space-y-4">
                        <div className="w-10 h-10 rounded-md flex items-center justify-center bg-primary/10 text-primary">
                          <Icon className="w-5 h-5" style={loc.iconColor ? { color: loc.iconColor } : undefined} />
                        </div>
                        <div>
                          <h3 className="font-medium">{loc.name}</h3>
                          <div className="flex items-center gap-4 mt-1 text-sm text-muted-foreground">
                            <span className="flex items-center gap-1">
                              <Folder className="w-3.5 h-3.5" />
                              {loc.folderCount} folders
                            </span>
                            <span className="flex items-center gap-1">
                              <Package className="w-3.5 h-3.5" />
                              {loc.itemCount} items
                            </span>
                          </div>
                        </div>
                        <div className="flex items-center text-sm text-primary">
                          View inventory
                          <ChevronRight className="w-4 h-4 ml-1" />
                        </div>
                      </CardContent>
                    </Card>
                  </Link>
                );
              })
            )}
          </div>

          {/* Low Stock Alert */}
          {stats?.lowStockItems && stats.lowStockItems.length > 0 && (
            <div className="space-y-1.5">
              <div className="flex items-center gap-1.5 px-3">
                <AlertTriangle className="w-3.5 h-3.5 text-warn" />
                <h2 className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Low Stock Items</h2>
              </div>
              <div className="rounded-xl bg-card divide-y divide-border/60">
                {stats.lowStockItems.slice(0, 5).map((item: any) => (
                  <Link 
                    key={item.id} 
                    href={item.locationSlug ? `/location/${item.locationSlug}/${item.folderSlug || item.folderId}?highlight=${item.id}` : "#"}
                    className="block w-full"
                  >
                    <div className="px-3 py-2 min-h-[44px] flex items-center justify-between gap-3 cursor-pointer transition-colors hover:bg-muted/50" data-testid={`card-low-stock-${item.id}`}>
                        <div className="min-w-0 flex-1">
                          <p className="text-sm font-medium break-words">{item.name}</p>
                          <p className="text-[13px] text-muted-foreground break-words">
                            {stats.locations.find(location => location.id === item.locationId)?.name ?? "Location unavailable"}
                            {" · "}{item.category === "wire" && item.wireLengthFt != null ? `${item.wireLengthFt} ft` : `Qty ${item.quantity ?? "—"}`}
                            {" · "}{item.category === "consumable" ? "Sundries" : item.category}
                          </p>
                        </div>
                        {item.consumableStatus && (
                          <StatusBadge tone={item.consumableStatus === "empty" ? "danger" : "warn"} className="capitalize">
                            {item.consumableStatus}
                          </StatusBadge>
                        )}
                    </div>
                  </Link>
                ))}
              </div>
            </div>
          )}

          {/* Recent Items */}
          {stats?.recentItems && stats.recentItems.length > 0 && (
            <div className="space-y-1.5">
              <h2 className="px-3 text-xs font-medium uppercase tracking-wide text-muted-foreground">Recently Updated</h2>
              <div className="rounded-xl bg-card divide-y divide-border/60">
                {stats.recentItems.slice(0, 6).map((item: any) => (
                  <Link 
                    key={item.id} 
                    href={item.locationSlug ? `/location/${item.locationSlug}/${item.folderSlug || item.folderId}?highlight=${item.id}` : "#"}
                    className="block w-full"
                  >
                    <div className="px-3 py-2 min-h-[44px] flex items-center justify-between gap-3 cursor-pointer transition-colors hover:bg-muted/50" data-testid={`card-recent-${item.id}`}>
                        <div className="min-w-0 flex-1">
                          <p className="text-sm font-medium break-words">{item.name}</p>
                          <p className="text-xs text-muted-foreground capitalize">{item.category === "consumable" ? "sundries" : item.category}</p>
                        </div>
                        {item.category === "consumable" ? (
                          <StatusBadge
                            className="capitalize"
                            tone={
                              item.consumableStatus === "filled" || item.consumableStatus === "good" ? "ok" :
                              item.consumableStatus === "low" ? "warn" :
                              item.consumableStatus === "ordered" ? "info" :
                              item.consumableStatus === "mid" ? "neutral" : "danger"
                            }
                          >
                            {item.consumableStatus}
                          </StatusBadge>
                        ) : item.category === "wire" ? (
                          <span className="text-sm font-medium tabular-nums text-muted-foreground flex-shrink-0">
                            {Math.round(parseFloat(String(item.wireLengthFt)) || 0)} ft
                          </span>
                        ) : (
                          <span className="text-sm font-medium tabular-nums text-muted-foreground flex-shrink-0">
                            {item.quantity}
                          </span>
                        )}
                    </div>
                  </Link>
                ))}
              </div>
            </div>
          )}

          {/* Empty State */}
          {!isLoading && (!stats?.locations || stats.locations.length === 0) && (
            <Card>
              <CardContent className="px-4 py-6 text-center">
                <Package className="w-4 h-4 text-muted-foreground mx-auto mb-2" />
                <h3 className="font-medium text-sm">No inventory yet</h3>
                <p className="text-sm text-muted-foreground mt-1">
                  Start by adding items to your locations
                </p>
              </CardContent>
            </Card>
          )}
        </div>
      </div>
    </>
  );
}

export { HomePage as HomePageContent };
