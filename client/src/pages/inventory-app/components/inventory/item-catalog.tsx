import { useMutation } from "@tanstack/react-query";
import { ExternalLink, Link2 } from "lucide-react";
import type { InventoryCatalog } from "@shared/inventory-catalog";
import { inventoryGroup } from "@shared/inventory-groups";
import type { Item } from "@shared/schema/inventory";
import { isSafeHttpsUrl } from "@shared/proposals/schemas";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { LayoutRow, LayoutStack } from "@/components/ui/layout-stack";
import { toast } from "@/hooks/use-toast";
import { apiRequest, queryClient } from "@/pages/inventory-app/lib/queryClient";

type ProductMatch = Exclude<InventoryCatalog, { status: "standalone" }>;

interface ItemCatalogProps {
  item: Item;
  catalog: ProductMatch;
  stockLocation?: string;
  stockLabel: string;
  manage: boolean;
  onClose: () => void;
}

/** The linked icon opens product details. Only explicit editor actions can change a link. */
export function ItemCatalogDialog({ item, catalog, stockLocation, stockLabel, manage, onClose }: ItemCatalogProps) {
  const { product } = catalog;
  const suggested = catalog.status === "suggested";
  const save = useMutation({
    mutationFn: (productId: string | null) =>
      apiRequest("PATCH", `/api/items/${item.id}/catalog`, { productId }),
    onSuccess: (_, productId) => {
      queryClient.invalidateQueries({ queryKey: ["/api/items"] });
      queryClient.invalidateQueries({ queryKey: ["/api/items/search"] });
      queryClient.invalidateQueries({ queryKey: [`/api/items/${item.id}`] });
      queryClient.invalidateQueries({ queryKey: ["/api/stats"] });
      toast({ title: productId ? `Linked to ${product.name}` : `${item.name} is standalone` });
      onClose();
    },
  });
  const details = [
    ["Brand", product.brand],
    ["Model", product.model],
    ["SKU", product.sku],
    ["Group", inventoryGroup({ ...item, catalog })],
    ["Location", stockLocation],
    ["Stock", stockLabel],
    ["Original name", !suggested && product.name !== item.name ? item.name : null],
  ];

  return (
    <Dialog open onOpenChange={open => { if (!open && !save.isPending) onClose(); }}>
      <DialogContent closeFirst viewport="dynamic" data-testid="dialog-item-catalog">
        <DialogHeader>
          <DialogTitle className="[overflow-wrap:anywhere]">
            {suggested ? "Possible catalog match" : product.name}
          </DialogTitle>
          <DialogDescription className="[overflow-wrap:anywhere]">
            {suggested ? item.name : product.isActive ? "Linked to catalog" : "Inactive catalog product"}
          </DialogDescription>
        </DialogHeader>

        <LayoutStack>
          {suggested && <p className="text-heading [overflow-wrap:anywhere]">{product.name}</p>}
          <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-2 text-control">
            {details.map(([label, value]) => value && (
              <div key={label} className="contents">
                <dt className="text-ink-muted">{label}</dt>
                <dd className="font-medium [overflow-wrap:anywhere]">{value}</dd>
              </div>
            ))}
          </dl>
          {product.productUrl && isSafeHttpsUrl(product.productUrl) && (
            <LayoutRow>
              <Button asChild size="inline" variant="link">
                <a href={product.productUrl} target="_blank" rel="noopener noreferrer">
                  Open product page <ExternalLink aria-hidden />
                </a>
              </Button>
            </LayoutRow>
          )}
          {suggested && (
            <p className="text-small text-ink-muted">
              Check the model before linking. You can still search by the original inventory name.
            </p>
          )}
          {manage && !suggested && (
            <p className="text-small text-ink-muted">
              Unlinking restores the original inventory name and keeps the stock count.
            </p>
          )}
          {save.isError && (
            <p role="alert" className="text-small text-danger">Couldn’t update this link. Refresh the item and try again.</p>
          )}
        </LayoutStack>
        <DialogFooter>
          {manage && suggested ? (
            <>
              <Button variant="outline" disabled={save.isPending} onClick={() => save.mutate(null)}
                data-testid="button-keep-standalone">Keep standalone</Button>
              <Button disabled={save.isPending || !product.isActive} onClick={() => save.mutate(product.id)}
                data-testid="button-link-product"><Link2 aria-hidden /> Link this product</Button>
            </>
          ) : (
            <>
              <Button variant="outline" disabled={save.isPending} onClick={onClose}>Back to inventory</Button>
              {manage && (
                <Button variant="destructive" disabled={save.isPending} onClick={() => save.mutate(null)}
                  data-testid="button-unlink-product">Unlink product</Button>
              )}
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function notifyZeroStock(name: string, undo: () => void, viewProduct: () => void) {
  const notice = toast({
    title: `${name} saved at 0 on hand`,
    description: (
      <LayoutRow space="section">
        <Button size="inline" variant="link" data-testid="button-zero-undo"
          onClick={() => { notice.dismiss(); undo(); }}>Undo</Button>
        <Button size="inline" variant="link" data-testid="button-zero-product"
          onClick={() => { notice.dismiss(); viewProduct(); }}>View product</Button>
      </LayoutRow>
    ),
  });
  return notice.dismiss;
}
