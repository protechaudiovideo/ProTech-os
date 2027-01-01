import { useQuery } from "@tanstack/react-query";
import { BookOpen, ChevronLeft, ExternalLink, Warehouse } from "lucide-react";
import { useLocation } from "wouter";
import type { InventoryCatalog, InventoryCatalogProduct } from "@shared/inventory-catalog";
import type { ItemWithReservation } from "@shared/inventory/reserved-items";
import { isSafeHttpsUrl } from "@shared/proposals/schemas";
import { PageHeader } from "@/components/ds";
import { GroupSection } from "@/components/ds/list";
import { LoadError } from "@/components/load-error";
import { Button } from "@/components/ui/button";
import { LayoutRow, LayoutStack } from "@/components/ui/layout-stack";
import { locationLabel } from "@/pages/inventory-app/lib/stock-view";
import { useAppBack } from "@/shell/AppBack";

type CatalogItem = ItemWithReservation & {
  catalog: InventoryCatalog | null;
  locationName: string;
  promisedQuantity: number;
};

function Details({ item, product }: { item: CatalogItem; product: InventoryCatalogProduct }) {
  const details = [
    ["Brand", product.brand],
    ["Model", product.model],
    ["Part number", product.sku],
  ].filter(([, value]) => value);
  const website = product.productUrl && isSafeHttpsUrl(product.productUrl) ? product.productUrl : null;
  const stock = item.category === "wire" ? `${Math.round(Number(item.wireLengthFt ?? 0))} ft`
    : item.category === "consumable" && item.sundryTrackingMode !== "quantity" ? item.consumableStatus
    : item.quantity;

  return (
    <>
      <LayoutStack space="tight">
        <h1 className="text-title">{product.name}</h1>
        {(product.category || website) && (
          <LayoutRow className="justify-between">
            {product.category && <p className="text-small text-ink-muted">{product.category}</p>}
            {website && (
              <Button asChild variant="link" size="inline">
                <a href={website} target="_blank" rel="noopener noreferrer">
                  Product website <ExternalLink aria-hidden />
                </a>
              </Button>
            )}
          </LayoutRow>
        )}
        {!product.isActive && <p className="text-small text-ink-muted">Inactive catalog product</p>}
      </LayoutStack>
      {details.length > 0 && (
        <GroupSection divided title={<span className="flex items-center gap-2"><BookOpen className="size-icon text-brand" aria-hidden />Product details</span>}>
          {details.map(([label, value]) => (
            <LayoutRow key={label} wrap={false} className="justify-between px-4 py-3">
              <span className="shrink-0 text-small text-ink-muted">{label}</span>
              <strong className="min-w-0 text-right text-control">{value}</strong>
            </LayoutRow>
          ))}
        </GroupSection>
      )}
      <GroupSection divided title={<span className="flex items-center gap-2"><Warehouse className="size-icon text-brand" aria-hidden />Inventory</span>}>
        <LayoutRow wrap={false} className="justify-between px-4 py-3">
          <span>{locationLabel(item.locationName)} · On shelf</span>
          <strong className="capitalize tabular-nums" data-testid="catalog-on-shelf">{stock ?? "—"}</strong>
        </LayoutRow>
        {typeof stock === "number" && (
          <>
            <LayoutRow className="justify-between px-4 py-3">
              <span>Reserved</span>
              <strong className="tabular-nums" data-testid="catalog-reserved">{item.promisedQuantity}</strong>
            </LayoutRow>
            <LayoutRow className="justify-between px-4 py-3">
              <span>Available</span>
              <strong className="tabular-nums" data-testid="catalog-available">{item.availableQuantity ?? "—"}</strong>
            </LayoutRow>
          </>
        )}
      </GroupSection>
    </>
  );
}

export function ItemCatalogPage({ productId, itemId }: { productId: string; itemId: string }) {
  const back = useAppBack();
  const [, navigate] = useLocation();
  // Use the inventory-safe catalog projection. Never substitute a similarly named
  // product or show cached stock belonging to an item whose link has changed.
  const { data: item, isPending, isError, error, refetch } = useQuery<CatalogItem>({
    queryKey: [`/api/items/${encodeURIComponent(itemId)}`],
    staleTime: 0,
    refetchOnWindowFocus: true,
    gcTime: 0,
  });
  const catalog = item?.catalog;
  return (
    <LayoutStack space="section" className="mx-auto w-full max-w-3xl px-4 py-4 text-control [overflow-wrap:anywhere] lg:px-6"
      data-testid="page-item-catalog">
      <PageHeader title="Product catalog" />
      {isPending ? <p role="status">Loading product…</p>
        : isError ? <LoadError label="this catalog product" error={error} retry={() => void refetch()} />
        : item.id === itemId && !item.isReserved && catalog?.status === "linked" && catalog.product.id === productId
          ? <Details item={item} product={catalog.product} />
          : <p role="status">This inventory item is no longer linked to that product.</p>}
      <LayoutRow>
        <Button size="sm" variant="secondary" onClick={back ?? (() => navigate("/", { replace: true }))}>
          <ChevronLeft aria-hidden />Return to inventory
        </Button>
      </LayoutRow>
    </LayoutStack>
  );
}
