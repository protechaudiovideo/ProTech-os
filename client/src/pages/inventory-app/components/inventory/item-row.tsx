import { LayoutRow } from '@/components/ui/layout-stack';
import { useState, useRef, useEffect, memo } from "react";
import { useLocation } from "wouter";
import { useMutation } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import {
  Minus,
  Plus,
  Trash2,
  Loader2,
  Check,
  GripVertical,
  Copy,
  Truck,
  RefreshCw,
  FolderInput,
  BookOpen,
  Link2,
} from "lucide-react";
import { EditIcon } from "@/components/ds/edit-icon";
import { useSetSelectMode } from "@/pages/inventory-app/lib/selection-context";
import { useAuth } from "@/pages/inventory-app/lib/auth";
import { queryClient, apiRequest } from "@/pages/inventory-app/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import { useLongPress } from "@/pages/inventory-app/hooks/use-long-press";
import { useTouchDrag } from "@/pages/inventory-app/hooks/use-touch-drag";
import { cn } from "@/pages/inventory-app/lib/utils";
import { ItemCatalogDialog, notifyZeroStock } from "./item-catalog";
import type { InventoryCatalog } from "@shared/inventory-catalog";
import { ReservationDetails } from "./reserved-item-row";
import { StatusBadge, type StatusTone, toneClasses } from "@/components/ds";
import type { Item, ConsumableStatus } from "@shared/schema/inventory";
import type { ReservationFields } from "@shared/inventory/reserved-items";

type StockCommitment = {
  promisedQuantity?: number;
  promisedTo?: Array<{ projectName: string; quantity: number }>;
};

// Quiet design-system tones (docs/design-system/component-Badge.md): green good, amber low, red empty, blue ordered.
const statusTones: Record<ConsumableStatus, StatusTone> = {
  filled: "ok",
  good: "ok",
  mid: "neutral",
  low: "warn",
  empty: "danger",
  ordered: "info",
};

const statusOrder: ConsumableStatus[] = ["ordered", "filled", "good", "mid", "low", "empty"];

const valueChipClass = "inline-flex items-center justify-center h-6 px-2 rounded-md text-small font-semibold tabular-nums whitespace-nowrap max-md:px-1 max-md:text-label";
// Align the glyphs with the right-hand status chip without moving their touch targets.
const stepIconClass = "scale-85 max-md:translate-x-1.5";

interface ItemRowProps {
  item: Item & Partial<ReservationFields> & StockCommitment & { catalog?: InventoryCatalog | null };
  stockLocation?: string;
  selectable?: boolean;
  selected?: boolean;
  onSelectChange?: (selected: boolean) => void;
  onEdit?: (item: Item) => void;
  onDuplicate?: (item: Item) => Promise<void>;
  onMove?: (item: Item) => void;
  draggable?: boolean;
  onDragStart?: (item: Item) => void;
  onDragEnd?: () => void;
  onDragOver?: (item: Item) => void;
  onDrop?: (item: Item) => void;
  isDragTarget?: boolean;
  onTouchDragOver?: (targetId: string, targetType: string) => void;
  onTouchDrop?: (targetId: string, targetType: string) => void;
  isHighlighted?: boolean;
  hideDragHandle?: boolean;
  hideProjectStatus?: boolean;
}

export const ItemRow = memo(function ItemRow({
  item,
  stockLocation,
  selectable,
  selected,
  onSelectChange,
  onEdit,
  onDuplicate,
  onMove,
  draggable,
  onDragStart,
  onDragEnd,
  onDragOver,
  onDrop,
  isDragTarget,
  onTouchDragOver,
  onTouchDrop,
  isHighlighted,
  hideDragHandle,
  hideProjectStatus,
}: ItemRowProps) {
  const setSelectMode = useSetSelectMode();
  const { user } = useAuth();
  const { toast } = useToast();
  const canEdit = !!user && user.role !== "viewer";
  const match = item.isReserved ? null : item.catalog;
  const catalog = match?.status === "standalone"
    ? match.dismissedCandidate
      ? { status: "suggested", source: "suggestion", product: match.dismissedCandidate } as const
      : null
    : match;
  const linked = catalog?.status === "linked";
  const displayName = linked ? catalog.product.name : item.name;
  const controlName = [displayName, item.variantLabel, stockLocation].filter(Boolean).join(" · ");
  const [, navigate] = useLocation();
  const viewProduct = () => {
    if (linked) navigate(`/catalog/${encodeURIComponent(catalog.product.id)}/${encodeURIComponent(item.id)}`);
  };
  const itemMenu = useRef<HTMLButtonElement>(null);
  const [manageCatalog, setManageCatalog] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [editingQty, setEditingQty] = useState(false);
  const [tempQty, setTempQty] = useState(String(item.quantity || 0));
  const [pendingQty, setPendingQty] = useState<number | null>(null);
  const qtyDebounceRef = useRef<{ timer: ReturnType<typeof setTimeout>; save: () => void } | null>(null);
  const dismissZeroNotice = useRef<(() => void) | null>(null);
  const [editingLength, setEditingLength] = useState(false);
  const [tempLength, setTempLength] = useState(String(Math.round(parseFloat(String(item.wireLengthFt)) || 0)));
  // Names wrap to two lines; a longer name shows in full when tapped.
  const [nameExpanded, setNameExpanded] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const rowRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (isHighlighted && rowRef.current) {
      rowRef.current.scrollIntoView({ behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth", block: "center" });
    }
  }, [isHighlighted]);

  // Touch drag hook for mobile support
  const touchDrag = useTouchDrag({
    item,
    onDragStart,
    onDragEnd,
    onDragOver: onTouchDragOver,
    onDrop: onTouchDrop,
    disabled: !draggable,
  });

  const longPressHandlers = useLongPress({
    threshold: 600,
    onLongPress: () => {
      if (canEdit && !selectable) {
        setSelectMode(true);
      }
    },
  });

  const updateMutation = useMutation({
    mutationFn: async (updates: Partial<Item> & { expectedUpdatedAt?: Item["updatedAt"]; expectedQuantity?: number }): Promise<Item> => {
      const response = await apiRequest("PATCH", `/api/items/${item.id}`, updates);
      return response.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: [`/api/items/${item.id}`] });
      queryClient.invalidateQueries({ queryKey: ["/api/items"] });
      queryClient.invalidateQueries({ queryKey: ["/api/items/search"], exact: false });
      queryClient.invalidateQueries({ queryKey: ["/api/stats"] });
    },
    onError: (error) => {
      setPendingQty(null);
      setTempQty(String(item.quantity || 0));
      const conflict = "status" in error && error.status === 409;
      if (conflict) {
        queryClient.invalidateQueries({ queryKey: ["/api/items"] });
        queryClient.invalidateQueries({ queryKey: ["/api/items/search"] });
        queryClient.invalidateQueries({ predicate: ({ queryKey: [key] }) => typeof key === "string" && key.endsWith("/page-data") });
      }
      toast({
        title: "Update failed",
        description: conflict ? "This item has changed. Check its count before adjusting it again." : error.message,
        variant: "destructive",
      });
    },
  });

  const deleteMutation = useMutation({
    mutationFn: async () => {
      return apiRequest("DELETE", `/api/items/${item.id}`);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/items"] });
      queryClient.invalidateQueries({ queryKey: ["/api/items/search"], exact: false });
      queryClient.invalidateQueries({ queryKey: ["/api/stats"] });
    },
    onError: (error) => {
      toast({
        title: "Delete failed",
        description: error.message,
        variant: "destructive",
      });
    },
  });

  const [duplicating, setDuplicating] = useState(false);

  const handleDuplicate = async () => {
    if (onDuplicate) {
      setDuplicating(true);
      try {
        await onDuplicate(item);
      } catch (error: any) {
        toast({
          title: "Duplicate failed",
          description: error.message,
          variant: "destructive",
        });
      } finally {
        setDuplicating(false);
      }
    }
  };

  const saveQuantity = (quantity: number) => {
    const previous = item.quantity ?? 0;
    updateMutation.mutate({ quantity }, {
      onSuccess: saved => {
        if (!linked || !previous || quantity !== 0 || saved.quantity !== 0) return;
        dismissZeroNotice.current = notifyZeroStock(
          displayName,
          // Check the saved revision atomically with the restore on the server.
          () => updateMutation.mutate({ quantity: previous, expectedQuantity: 0, expectedUpdatedAt: saved.updatedAt }),
          viewProduct,
        );
      },
    });
  };

  // A filter, search or navigation can remove this row before the debounce ends.
  // Flush the last requested count once instead of discarding it on unmount.
  const flushQuantity = () => {
    const queued = qtyDebounceRef.current;
    if (!queued) return;
    clearTimeout(queued.timer);
    qtyDebounceRef.current = null;
    queued.save();
  };

  const handleQuantityChange = (delta: number) => {
    const base = pendingQty ?? item.quantity ?? 0;
    const quantity = Math.max(0, base + delta);
    if (base === quantity) return;
    dismissZeroNotice.current?.();
    dismissZeroNotice.current = null;
    if (qtyDebounceRef.current) clearTimeout(qtyDebounceRef.current.timer);
    setPendingQty(quantity);
    qtyDebounceRef.current = quantity === (item.quantity ?? 0) ? null : {
      timer: setTimeout(flushQuantity, 1500),
      save: () => saveQuantity(quantity),
    };
  };

  useEffect(() => () => {
    dismissZeroNotice.current?.();
    dismissZeroNotice.current = null;
    flushQuantity();
  }, [item.id]);

  // Reset pending quantity when item data updates from server
  useEffect(() => {
    if (pendingQty !== null && item.quantity === pendingQty) {
      setPendingQty(null);
    }
  }, [item.quantity, pendingQty]);

  useEffect(() => {
    if (!editingQty) {
      setTempQty(String(pendingQty ?? item.quantity ?? 0));
    }
  }, [editingQty, item.quantity, pendingQty]);

  const handleQuantitySubmit = () => {
    const qty = parseInt(tempQty, 10);
    if (Number.isSafeInteger(qty) && qty >= 0) {
      if (qtyDebounceRef.current) clearTimeout(qtyDebounceRef.current.timer);
      qtyDebounceRef.current = null;
      setPendingQty(qty);
      if (qty !== (item.quantity ?? 0)) saveQuantity(qty);
    } else {
      flushQuantity();
    }
    setEditingQty(false);
  };

  const handleLengthSubmit = () => {
    const length = Math.round(parseFloat(tempLength));
    if (!isNaN(length) && length >= 0) {
      updateMutation.mutate({ wireLengthFt: String(length) });
    }
    setEditingLength(false);
  };

  const isUpdating = updateMutation.isPending;
  const stock = item.category === "consumable" && item.sundryTrackingMode !== "quantity" ? item.consumableStatus : null;
  const nextStock = stock && statusOrder[(statusOrder.indexOf(stock) + 1) % statusOrder.length];
  const stockBadge = stock && (
    <StatusBadge tone={statusTones[stock]} dot={false} className="capitalize"
      testId={canEdit ? undefined : `button-status-${item.id}`}>
      {isUpdating ? <Loader2 aria-hidden className="size-3 animate-spin" />
        : stock === "ordered" ? <Truck aria-hidden className="size-3" />
        : canEdit ? <RefreshCw aria-hidden className="size-3" /> : null}
      {stock}
    </StatusBadge>
  );
  const committed = !item.isReserved && (item.promisedQuantity ?? 0) > 0;
  const promises = item.promisedTo ?? [];

  const handleRowClick = () => {
    if (selectable && onSelectChange) {
      onSelectChange(!selected);
    }
  };

  const variant = item.groupName && item.variantLabel;
  const label = linked ? displayName : variant || item.name;
  const showProduct = !selectable && linked;
  const quantity = pendingQty ?? item.quantity ?? 0;
  const name = (
    <span className="flex min-w-0 flex-wrap items-baseline gap-x-2 [overflow-wrap:anywhere]">
      <span className={cn("text-control max-md:text-small font-medium leading-snug", !nameExpanded && "line-clamp-2")}
        data-testid={`text-name-${item.id}`}>{label}</span>
      {variant && <span className="min-w-0 truncate text-label text-ink-muted">{linked ? variant : item.name}</span>}
      {stockLocation && (
        <span className="min-w-0 text-label text-ink-muted" data-testid={`stock-location-${item.id}`}>{stockLocation}</span>
      )}
    </span>
  );

  return (
    <>
      <div
        ref={rowRef}
        className={cn(
          "flex items-center gap-2 px-3 py-1 max-md:pl-2.5 max-md:pr-0 max-md:py-px min-h-[40px] rounded-lg transition-colors border border-transparent overflow-hidden focus-within:overflow-visible",
          "hover:bg-muted/50",
          (item.isReserved || committed) && "flex-wrap gap-y-0",
          selectable && "cursor-pointer",
          selected && "bg-blue-500/10 border-blue-500/30",
          isDragTarget && "bg-primary/20 border-primary/50",
          isHighlighted && "ring-2 ring-primary ring-offset-2 ring-offset-background bg-primary/10"
        )}
        onClick={selectable ? handleRowClick : undefined}
        data-testid={`row-item-${item.id}`}
        data-selected={selected ? "true" : undefined}
        data-highlighted={isHighlighted ? "true" : undefined}
        data-drop-target={draggable ? "true" : undefined}
        data-drop-id={item.id}
        data-drop-type="item"
        onDragOver={(e) => {
          if (draggable) {
            e.preventDefault();
            onDragOver?.(item);
          }
        }}
        onDrop={(e) => {
          e.preventDefault();
          onDrop?.(item);
        }}
        {...(canEdit && !selectable ? longPressHandlers : {})}
      >
        {/* Drag handle - CSS transition for better performance */}
        <div
          className={cn(
            "overflow-hidden flex-shrink-0 transition-all duration-200 ease-out",
            (draggable && !hideDragHandle) ? "w-4 opacity-100 mr-0" : "w-0 opacity-0 -mr-2"
          )}
        >
          <div
            draggable
            onDragStart={(e) => {
              e.dataTransfer.effectAllowed = "move";
              onDragStart?.(item);
            }}
            onDragEnd={() => onDragEnd?.()}
            className={cn(
              "cursor-grab active:cursor-grabbing",
              touchDrag.isDragging && "opacity-50"
            )}
            {...touchDrag.dragHandleProps}
          >
            <GripVertical
              className="w-4 h-4 text-muted-foreground"
              data-testid={`drag-handle-${item.id}`}
            />
          </div>
        </div>

        <div className="flex-1 min-w-0">
          <div className={cn("flex items-center min-w-0 overflow-hidden focus-within:overflow-visible", showProduct ? "w-fit" : "gap-1.5")}>
            {item.isOrdered && (
              <Truck className={cn("w-4 h-4 text-yellow-600 dark:text-yellow-400 flex-shrink-0", showProduct && "mr-1.5")} data-testid={`icon-ordered-${item.id}`} />
            )}
            {selectable ? (
              <Button surface="item" size="lg" type="button" aria-pressed={selected}>{name}</Button>
            ) : canEdit ? (
              <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
                <DropdownMenuTrigger asChild>
                  <Button ref={itemMenu} surface="item" size="sm" type="button"
                    aria-label={`Actions for ${controlName}`}
                    data-testid={`button-item-menu-${item.id}`}
                    // Radix opens on pointer-down by default. Wait for a click so a drag can scroll or select.
                    onPointerDown={e => e.preventDefault()}
                    onClick={e => { e.stopPropagation(); setMenuOpen(true); }}
                  >
                    {name}
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="start" data-interactive="" className="min-w-52 max-w-[min(20rem,90vw)] max-md:[&_[role=menuitem]]:min-h-11" onClick={e => e.stopPropagation()}>
                  <DropdownMenuLabel className="whitespace-normal [overflow-wrap:anywhere]">
                    {displayName}{item.variantLabel && ` · ${item.variantLabel}`}
                  </DropdownMenuLabel>
                  <DropdownMenuSeparator />
                  {catalog && (
                    <DropdownMenuItem onSelect={() => setManageCatalog(true)} data-testid={`menu-catalog-${item.id}`}>
                      <Link2 aria-hidden className="mr-2 size-icon" />
                      {linked ? "Manage catalog link" : match?.status === "standalone" ? "Link to catalog" : "Review catalog match"}
                    </DropdownMenuItem>
                  )}
                  {onEdit && (
                    <DropdownMenuItem onClick={() => onEdit(item)} data-testid={`menu-edit-${item.id}`}>
                      <EditIcon className="mr-2" />
                      Edit Item
                    </DropdownMenuItem>
                  )}
                  {onDuplicate && (
                    <DropdownMenuItem
                      onClick={handleDuplicate}
                      disabled={duplicating}
                      data-testid={`menu-duplicate-${item.id}`}
                    >
                      <Copy className="w-4 h-4 mr-2" />
                      Duplicate
                    </DropdownMenuItem>
                  )}
                  {onMove && (
                    <DropdownMenuItem
                      onClick={() => onMove(item)}
                      data-testid={`menu-move-${item.id}`}
                    >
                      <FolderInput className="w-4 h-4 mr-2" />
                      Move
                    </DropdownMenuItem>
                  )}
                  <DropdownMenuSeparator />
                  <DropdownMenuItem onClick={() => setDeleteOpen(true)} tone="destructive" data-testid={`menu-delete-${item.id}`}>
                    <Trash2 className="w-4 h-4 mr-2" />
                    Delete
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            ) : (
              <Button surface="item" size="lg" type="button" aria-expanded={nameExpanded}
                onClick={() => setNameExpanded(v => !v)}>{name}</Button>
            )}
            {showProduct && (
              <Button variant="ghost" size="sm" iconOnly="always" tone="brand" type="button"
                aria-label={`View product for ${controlName}`}
                data-testid={`button-product-${item.id}`}
                onClick={viewProduct}>
                <BookOpen aria-hidden className="scale-85" />
              </Button>
            )}
          </div>
        </div>

        {/* Trailing controls container - always flush right */}
        <div className="ml-auto flex items-center gap-2 flex-shrink-0 max-md:flex-col max-md:gap-0.5">
          {(item.category === "device" || item.category === "equipment" || (item.category === "consumable" && item.sundryTrackingMode === "quantity")) && (
            <div className="flex items-center gap-1 max-md:gap-0">
              {canEdit && <div className="w-7 max-md:w-10">
                <Button
                  variant="ghost"
                  size="step" iconOnly="always"
                  disabled={isUpdating}
                  onClick={(e) => { e.stopPropagation(); handleQuantityChange(-1); }}
                  aria-label={`Decrease quantity for ${controlName}`}
                  data-testid={`button-qty-minus-${item.id}`}
                >
                  <Minus className={stepIconClass} />
                </Button>
              </div>}

              {editingQty ? (
                <div className={cn("@container", tempQty.length > 7 ? "w-28" : tempQty.length > 5 ? "w-20" : "w-14")}>
                  <Input
                    type="number"
                    inputMode="numeric"
                    value={tempQty}
                    onChange={(e) => setTempQty(e.target.value)}
                    onBlur={handleQuantitySubmit}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") e.currentTarget.blur();
                    }}
                    onClick={(e) => e.stopPropagation()}
                    variant="decimal" density="step" className="tabular-nums"
                    autoFocus
                    aria-label={`Quantity for ${controlName}`}
                    data-testid={`input-qty-${item.id}`}
                  />
                </div>
              ) : (
                <Button surface="cell" size="step" type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    dismissZeroNotice.current?.();
                    dismissZeroNotice.current = null;
                    if (qtyDebounceRef.current) clearTimeout(qtyDebounceRef.current.timer);
                    setEditingQty(true);
                  }}
                  disabled={!canEdit || isUpdating}
                  aria-label={`Quantity for ${controlName}: ${quantity}`}
                  className={canEdit ? "max-md:justify-end" : undefined}
                  data-testid={`text-qty-${item.id}`}
                >
                  <strong className="inline-flex items-center justify-center md:min-h-7 md:min-w-9">
                    <span className={`${valueChipClass} min-w-8 max-md:min-w-7 ${quantity === 0 ? "bg-danger-soft text-danger" : "bg-muted text-foreground"}`}>
                      {quantity}
                    </span>
                  </strong>
                </Button>
              )}

              {canEdit && <div className="w-7 max-md:w-10">
                <Button
                  variant="ghost"
                  size="step" iconOnly="always"
                  disabled={isUpdating}
                  onClick={(e) => { e.stopPropagation(); handleQuantityChange(1); }}
                  aria-label={`Increase quantity for ${controlName}`}
                  data-testid={`button-qty-plus-${item.id}`}
                >
                  <Plus className={stepIconClass} />
                </Button>
              </div>}
            </div>
          )}


          {item.category === "wire" && (
            editingLength ? (
              <LayoutRow space="tight" wrap={false}>
                <Input
                  type="number"
                  inputMode="numeric"
                  value={tempLength}
                  onChange={(e) => setTempLength(e.target.value)}
                  onBlur={handleLengthSubmit}
                  onKeyDown={(e) => e.key === "Enter" && handleLengthSubmit()}
                  onClick={(e) => e.stopPropagation()}
                  density="step" className="w-20 text-center tabular-nums [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
                  autoFocus
                  aria-label={`Length in feet for ${controlName}`}
                  data-testid={`input-length-${item.id}`}
                />
                <span className="text-xs text-muted-foreground">ft</span>
              </LayoutRow>
            ) : (
              <Button surface="cell" size="step" type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  if (canEdit) {
                    setTempLength(String(Math.round(parseFloat(String(item.wireLengthFt)) || 0)));
                    setEditingLength(true);
                  }
                }}
                disabled={!canEdit}
                aria-label={isUpdating ? `Length in feet for ${controlName}` : undefined}
                aria-busy={isUpdating}
                data-testid={`text-length-${item.id}`}
              >
                <span className={`${valueChipClass} bg-muted text-foreground`}>
                  {isUpdating ? <Loader2 className="w-3 h-3 animate-spin" /> : `${Math.round(parseFloat(String(item.wireLengthFt)) || 0)} ft`}
                </span>
              </Button>
            )
          )}


          {stockBadge && (
            <span className="inline-flex shrink-0 max-md:mr-2">
              {canEdit && nextStock ? (
                <Button surface="status" type="button"
                  disabled={isUpdating} aria-busy={isUpdating}
                  aria-label={`${controlName}: ${stock}. Change stock to ${nextStock}`}
                  onClick={(event) => {
                    event.stopPropagation();
                    updateMutation.mutate({ consumableStatus: nextStock });
                  }}
                  data-testid={`button-status-${item.id}`}
                >
                  {stockBadge}
                </Button>
              ) : stockBadge}
            </span>
          )}

          {item.projectStatus && !hideProjectStatus && !item.isReserved && (
            <Badge
              variant="outline"
              className={cn(
                "capitalize flex-shrink-0 border-0",
                // Soft tints that keep each place's own colour, so technicians still tell them apart at a glance.
                item.projectStatus === "inventory" && "bg-blue-500/10 text-blue-700 dark:text-blue-300",
                item.projectStatus === "locker" && "bg-purple-500/10 text-purple-700 dark:text-purple-300",
                item.projectStatus === "van" && "bg-orange-500/10 text-orange-700 dark:text-orange-300",
                item.projectStatus === "on_site" && toneClasses.ok,
              )}
              data-testid={`badge-project-status-${item.id}`}
            >
              {item.projectStatus === "on_site" ? "On-Site" : item.projectStatus}
            </Badge>
          )}


        </div>
        {item.isReserved && (
          <div className="min-w-0 basis-full pb-1">
            <ReservationDetails
              item={item}
              inProjectFolder={hideProjectStatus || item.reservedProjectFolderId === item.folderId}
            />
          </div>
        )}
        {committed && (
          <p className="min-w-0 basis-full pb-1 text-xs leading-4 text-muted-foreground [overflow-wrap:anywhere]" data-testid={`commitment-${item.id}`}>
            {item.availableQuantity != null && `${item.availableQuantity} available · `}
            {item.promisedQuantity} reserved
            {promises.length > 0 && ` for ${promises[0].projectName}`}
            {promises.length > 1 && ` + ${promises.length - 1} more`}
          </p>
        )}
      </div>

      {canEdit && manageCatalog && catalog && (
        <ItemCatalogDialog
          itemMenu={itemMenu}
          item={item}
          catalog={catalog}
          stockLocation={stockLocation}
          stockLabel={stock
            ? stock[0].toUpperCase() + stock.slice(1)
            : item.category === "wire" ? `${Math.round(Number(item.wireLengthFt) || 0)} ft` : `${quantity} on hand`}
          onClose={() => setManageCatalog(false)}
        />
      )}

      <AlertDialog open={deleteOpen} onOpenChange={setDeleteOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete item?</AlertDialogTitle>
            <AlertDialogDescription>
              Are you sure you want to delete "{item.name}"? This action cannot be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel data-testid="button-cancel-delete">Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => deleteMutation.mutate()}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              aria-label={deleteMutation.isPending ? `Deleting ${item.name}` : undefined}
              data-testid="button-confirm-delete"
            >
              {deleteMutation.isPending ? <Loader2 className="w-4 h-4 animate-spin" /> : "Delete"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
});
