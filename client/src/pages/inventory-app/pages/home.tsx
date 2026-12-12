import { useQuery } from "@tanstack/react-query";
import { Link } from "wouter";
import { Card, CardContent, CardHeader, CardTitle } from "@/pages/inventory-app/components/ui/card";
import { Skeleton } from "@/pages/inventory-app/components/ui/skeleton";
import { Badge } from "@/pages/inventory-app/components/ui/badge";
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
      <div className="flex-1 overflow-y-auto pb-20 lg:pb-6">
        <div className="p-4 lg:p-6 space-y-6">
          {/* Header */}
          <div>
            <h1 className="font-heading text-2xl font-semibold tracking-tight">Dashboard</h1>
            <p className="text-sm text-muted-foreground mt-1">
              Overview of your inventory across all locations
            </p>
          </div>

          {/* Location Cards */}
          <div className={isMobile ? "grid grid-cols-1 gap-2" : "grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3"}>
            {isLoading ? (
              <>
                <Skeleton className={isMobile ? "h-16" : "h-32"} />
                <Skeleton className={isMobile ? "h-16" : "h-32"} />
                <Skeleton className={isMobile ? "h-16" : "h-32"} />
              </>
            ) : (
              stats?.locations.map((loc) => {
                const Icon = getFolderIcon(loc.type);

                if (isMobile) {
                  return (
                    <Link key={loc.id} href={`/location/${loc.slug || loc.id}`}>
                      <div 
                        className="flex items-center justify-between gap-3 p-3 rounded-md border bg-card hover-elevate cursor-pointer transition-all"
                        data-testid={`card-location-${loc.id}`}
                      >
                        <div className="flex items-center gap-3">
                          <div className="w-10 h-10 rounded-md flex items-center justify-center bg-primary/10">
                            <Icon className="w-5 h-5 text-primary" style={loc.iconColor ? { color: loc.iconColor } : undefined} />
                          </div>
                          <div>
                            <h3 className="font-medium">{loc.name}</h3>
                            <p className="text-xs text-muted-foreground">
                              {loc.folderCount} folders · {loc.itemCount} items
                            </p>
                          </div>
                        </div>
                        <ChevronRight className="w-4 h-4 text-muted-foreground flex-shrink-0" />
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
            <div className="space-y-3">
              <div className="flex items-center gap-2">
                <AlertTriangle className="w-5 h-5 text-amber-500" />
                <h2 className="text-lg font-medium">Low Stock Items</h2>
              </div>
              <div className="grid grid-cols-1 gap-2 md:grid-cols-2">
                {stats.lowStockItems.slice(0, 5).map((item: any) => (
                  <Link 
                    key={item.id} 
                    href={item.locationSlug ? `/location/${item.locationSlug}/${item.folderSlug || item.folderId}?highlight=${item.id}` : "#"}
                    className="block w-full"
                  >
                    <Card className="hover-elevate cursor-pointer overflow-hidden" data-testid={`card-low-stock-${item.id}`}>
                      <CardContent className="p-4 flex items-center justify-between gap-4">
                        <div className="flex items-center gap-3 min-w-0 flex-1">
                          <div className="w-9 h-9 rounded-md bg-amber-500/10 flex items-center justify-center flex-shrink-0">
                            <Package className="w-4 h-4 text-amber-600 dark:text-amber-400" />
                          </div>
                          <div className="min-w-0">
                            <p className="font-medium truncate">{item.name}</p>
                            <p className="text-xs text-muted-foreground capitalize">{item.category === "consumable" ? "sundries" : item.category}</p>
                          </div>
                        </div>
                        <Badge
                          variant={item.consumableStatus === "empty" ? "destructive" : "secondary"}
                          className="capitalize flex-shrink-0"
                        >
                          {item.consumableStatus}
                        </Badge>
                      </CardContent>
                    </Card>
                  </Link>
                ))}
              </div>
            </div>
          )}

          {/* Recent Items */}
          {stats?.recentItems && stats.recentItems.length > 0 && (
            <div className="space-y-3">
              <h2 className="text-lg font-medium">Recently Updated</h2>
              <div className="grid grid-cols-1 gap-2 md:grid-cols-2">
                {stats.recentItems.slice(0, 6).map((item: any) => (
                  <Link 
                    key={item.id} 
                    href={item.locationSlug ? `/location/${item.locationSlug}/${item.folderSlug || item.folderId}?highlight=${item.id}` : "#"}
                    className="block w-full"
                  >
                    <Card className="hover-elevate cursor-pointer overflow-hidden" data-testid={`card-recent-${item.id}`}>
                      <CardContent className="p-3 flex items-center justify-between gap-3">
                        <div className="min-w-0 flex-1">
                          <p className="text-sm font-medium truncate">{item.name}</p>
                          <p className="text-xs text-muted-foreground capitalize">{item.category === "consumable" ? "sundries" : item.category}</p>
                        </div>
                        {item.category === "consumable" ? (
                          <Badge 
                            variant="secondary" 
                            className={`capitalize flex-shrink-0 ${
                              item.consumableStatus === "filled" ? "bg-emerald-500/20 text-emerald-700 dark:text-emerald-300" :
                              item.consumableStatus === "good" ? "bg-sky-500/20 text-sky-700 dark:text-sky-300" :
                              item.consumableStatus === "mid" ? "bg-amber-500/20 text-amber-700 dark:text-amber-300" :
                              item.consumableStatus === "low" ? "bg-orange-500/20 text-orange-700 dark:text-orange-300" :
                              item.consumableStatus === "ordered" ? "bg-yellow-500/20 text-yellow-700 dark:text-yellow-300" :
                              "bg-red-500/20 text-red-700 dark:text-red-300"
                            }`}
                          >
                            {item.consumableStatus}
                          </Badge>
                        ) : item.category === "wire" ? (
                          <Badge variant="secondary" className="text-xs tabular-nums flex-shrink-0">
                            {Math.round(parseFloat(String(item.wireLengthFt)) || 0)} ft
                          </Badge>
                        ) : (
                          <Badge variant="secondary" className="text-xs tabular-nums flex-shrink-0">
                            {item.quantity}
                          </Badge>
                        )}
                      </CardContent>
                    </Card>
                  </Link>
                ))}
              </div>
            </div>
          )}

          {/* Empty State */}
          {!isLoading && (!stats?.locations || stats.locations.length === 0) && (
            <Card>
              <CardContent className="p-8 text-center">
                <div className="w-16 h-16 rounded-full bg-muted mx-auto flex items-center justify-center mb-4">
                  <Package className="w-8 h-8 text-muted-foreground" />
                </div>
                <h3 className="font-medium text-lg">No inventory yet</h3>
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
