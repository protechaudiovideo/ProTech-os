import { useState, useRef, useEffect, memo } from "react";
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
  FolderInput,
} from "lucide-react";
import { EditIcon } from "@/components/ds/edit-icon";
import { useSetSelectMode } from "@/pages/inventory-app/lib/selection-context";
import { useAuth } from "@/pages/inventory-app/lib/auth";
import { queryClient, apiRequest } from "@/pages/inventory-app/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import { useLongPress } from "@/pages/inventory-app/hooks/use-long-press";
import { useTouchDrag } from "@/pages/inventory-app/hooks/use-touch-drag";
import { cn } from "@/pages/inventory-app/lib/utils";
import { ReservationDetails } from "./reserved-item-row";
import { toneClasses } from "@/components/ds";
import type { Item, ConsumableStatus } from "@shared/schema/inventory";
import type { ReservationFields } from "@shared/inventory/reserved-items";

type StockCommitment = {
  promisedQuantity?: number;
  promisedTo?: Array<{ projectName: string; quantity: number }>;
};

// Quiet design-system tones (docs/design-system/component-Badge.md): green good, amber low, red empty, blue ordered.
const statusColors: Record<ConsumableStatus, string> = {
  filled: toneClasses.ok,
  good: toneClasses.ok,
  mid: toneClasses.neutral,
  low: toneClasses.warn,
  empty: toneClasses.danger,
  ordered: toneClasses.info,
};

const statusOrder: ConsumableStatus[] = ["ordered", "filled", "good", "mid", "low", "empty"];

// Keep a full tap target around the smaller quantity and wire-length chips.
const valueButtonClass = "inline-flex items-center justify-center rounded-md max-md:h-10 max-md:min-w-10 enabled:cursor-pointer";
const valueChipClass = "inline-flex items-center justify-center h-7 px-2 rounded-md text-sm font-semibold tabular-nums bg-muted text-foreground whitespace-nowrap max-md:h-[26px] max-md:px-1 max-md:text-[13px]";
// Shift the glyphs 6px towards the row edge without moving their 40px tap areas.
const stepButtonClass = "h-7 w-7 min-h-0 p-0 max-md:size-10 max-md:pl-3";

interface ItemRowProps {
  item: Item & Partial<ReservationFields> & StockCommitment;
  selectable?: boolean;
  selected?: boolean;
  onSelectChange?: (selected: boolean) => void;
  onEdit?: (item: Item) => void;
  onLocate?: () => void;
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
  selectable, 
  selected, 
  onSelectChange, 
  onEdit,
  onLocate,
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
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [editingQty, setEditingQty] = useState(false);
  const [tempQty, setTempQty] = useState(String(item.quantity || 0));
  const [pendingQty, setPendingQty] = useState<number | null>(null);
  const qtyDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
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
    mutationFn: async (updates: Partial<Item>) => {
      const response = await apiRequest("PATCH", `/api/items/${item.id}`, updates);
      return response.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/items"] });
      queryClient.invalidateQueries({ queryKey: ["/api/items/search"], exact: false });
      queryClient.invalidateQueries({ queryKey: ["/api/stats"] });
    },
    onError: (error) => {
      setPendingQty(null);
      setTempQty(String(item.quantity || 0));
      toast({
        title: "Update failed",
        description: error.message,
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

  const handleQuantityChange = (delta: number) => {
    // Use pending quantity if there's one, otherwise use the item's current quantity
    const baseQty = pendingQty !== null ? pendingQty : (item.quantity || 0);
    const newQty = Math.max(0, baseQty + delta);
    setPendingQty(newQty);
    
    // Clear existing debounce timer
    if (qtyDebounceRef.current) {
      clearTimeout(qtyDebounceRef.current);
    }
    
    // Set new debounce timer - send update after 1.5 seconds of no changes
    qtyDebounceRef.current = setTimeout(() => {
      updateMutation.mutate({ quantity: newQty });
      qtyDebounceRef.current = null;
    }, 1500);
  };
  
  // Cleanup debounce timer on unmount
  useEffect(() => {
    return () => {
      if (qtyDebounceRef.current) {
        clearTimeout(qtyDebounceRef.current);
      }
    };
  }, []);
  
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
    if (!isNaN(qty) && qty >= 0) {
      setPendingQty(qty);
      updateMutation.mutate({ quantity: qty });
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

  const handleStatusCycle = () => {
    if (!item.consumableStatus) return;
    const currentIdx = statusOrder.indexOf(item.consumableStatus);
    const nextIdx = (currentIdx + 1) % statusOrder.length;
    updateMutation.mutate({ consumableStatus: statusOrder[nextIdx] });
  };

  const isUpdating = updateMutation.isPending;
  const committed = !item.isReserved && (item.promisedQuantity ?? 0) > 0;
  const promises = item.promisedTo ?? [];

  const handleRowClick = () => {
    if (selectable && onSelectChange) {
      onSelectChange(!selected);
    }
  };

  const label = item.groupName && item.variantLabel ? item.variantLabel : item.name;
  const name = (
    <span className="block min-w-0">
      <span className={cn("block text-sm max-md:text-[13px] font-medium leading-snug [overflow-wrap:anywhere]", !nameExpanded && "line-clamp-2")} data-testid={`text-name-${item.id}`}>{label}</span>
      {item.groupName && item.variantLabel && <span className="block truncate text-xs text-muted-foreground">{item.name}</span>}
    </span>
  );

  return (
    <>
      <div
        ref={rowRef}
        className={cn(
          "flex items-center gap-2 px-3 py-1 max-md:pl-2.5 max-md:pr-0 max-md:py-px min-h-[40px] rounded-lg transition-colors border border-transparent overflow-hidden",
          "hover:bg-muted/50",
          (item.isReserved || committed) && "flex-wrap gap-y-0",
          selectable && "cursor-pointer",
          selected && "bg-blue-500/10 border-blue-500/30",
          isDragTarget && "bg-primary/20 border-primary/50",
          isHighlighted && "ring-2 ring-primary ring-offset-2 ring-offset-background bg-primary/10"
        )}
        onClick={selectable ? handleRowClick : undefined}
        data-testid={`row-item-${item.id}`}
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
          <div className="flex items-center gap-1.5 min-w-0 overflow-hidden">
            {item.isOrdered && (
              <Truck className="w-4 h-4 text-yellow-600 dark:text-yellow-400 flex-shrink-0" data-testid={`icon-ordered-${item.id}`} />
            )}
            {selectable ? (
              <button type="button" aria-pressed={selected} className="min-h-10 max-md:min-h-10! min-w-0 flex-1 text-left">{name}</button>
            ) : canEdit ? (
              <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
                <DropdownMenuTrigger asChild>
                  <button
                    type="button"
                    className="min-h-8 min-w-0 flex-1 rounded text-left hover:text-primary hover:underline focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary max-md:min-h-10!"
                    aria-label={`Actions for ${item.name}${item.variantLabel ? " · " + item.variantLabel : ""}`}
                    data-testid={`button-item-menu-${item.id}`}
                    // Radix opens on pointer-down by default. Wait for a click so a drag can scroll or select.
                    onPointerDown={e => e.preventDefault()}
                    onClick={e => { e.stopPropagation(); setMenuOpen(true); }}
                  >
                    {name}
                  </button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="start" data-interactive="" className="min-w-52 max-w-[min(20rem,90vw)] max-md:[&_[role=menuitem]]:min-h-11" onClick={e => e.stopPropagation()}>
                  <DropdownMenuLabel className="whitespace-normal [overflow-wrap:anywhere]">
                    {item.name}{item.variantLabel && ` · ${item.variantLabel}`}
                  </DropdownMenuLabel>
                  <DropdownMenuSeparator />
                  {onLocate && <DropdownMenuItem onSelect={onLocate}><FolderInput className="mr-2 size-4" /> Show in folder</DropdownMenuItem>}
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
                  <DropdownMenuItem onClick={() => setDeleteOpen(true)} className="text-destructive" data-testid={`menu-delete-${item.id}`}>
                    <Trash2 className="w-4 h-4 mr-2" />
                    Delete
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            ) : (
              <button type="button" className="min-h-10 max-md:min-h-10! min-w-0 flex-1 text-left" aria-expanded={onLocate ? undefined : nameExpanded}
                aria-label={onLocate ? 'Show ' + item.name + ' in folder' : undefined}
                onClick={onLocate ?? (() => setNameExpanded(v => !v))}>{name}</button>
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
                  size="sm"
                  className={stepButtonClass}
                  disabled={isUpdating}
                  onClick={(e) => { e.stopPropagation(); handleQuantityChange(-1); }}
                  aria-label={`Decrease quantity for ${item.name}`}
                  data-testid={`button-qty-minus-${item.id}`}
                >
                  <Minus className="w-3.5 h-3.5" />
                </Button>
              </div>}

              {editingQty ? (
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
                  className="w-14 h-7 max-md:h-10 max-md:px-1 text-center tabular-nums"
                  autoFocus
                  aria-label={`Quantity for ${item.name}`}
                  data-testid={`input-qty-${item.id}`}
                />
              ) : (
                <button
                  onClick={(e) => { e.stopPropagation(); canEdit && setEditingQty(true); }}
                  disabled={!canEdit}
                  aria-label={`Quantity for ${item.name}: ${pendingQty ?? item.quantity}`}
                  className={cn(valueButtonClass, canEdit && "max-md:justify-end")}
                  data-testid={`text-qty-${item.id}`}
                >
                  <span className={cn(valueChipClass, "min-w-9 max-md:min-w-7")}>
                    {pendingQty ?? item.quantity}
                  </span>
                </button>
              )}

              {canEdit && <div className="w-7 max-md:w-10">
                <Button
                  variant="ghost"
                  size="sm"
                  className={stepButtonClass}
                  disabled={isUpdating}
                  onClick={(e) => { e.stopPropagation(); handleQuantityChange(1); }}
                  aria-label={`Increase quantity for ${item.name}`}
                  data-testid={`button-qty-plus-${item.id}`}
                >
                  <Plus className="w-3.5 h-3.5" />
                </Button>
              </div>}
            </div>
          )}


          {item.category === "wire" && (
            editingLength ? (
              <div className="flex items-center gap-1">
                <Input
                  type="number"
                  inputMode="numeric"
                  value={tempLength}
                  onChange={(e) => setTempLength(e.target.value)}
                  onBlur={handleLengthSubmit}
                  onKeyDown={(e) => e.key === "Enter" && handleLengthSubmit()}
                  onClick={(e) => e.stopPropagation()}
                  className="w-20 h-7 max-md:h-10 text-center tabular-nums [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
                  autoFocus
                  aria-label={`Length in feet for ${item.name}`}
                  data-testid={`input-length-${item.id}`}
                />
                <span className="text-xs text-muted-foreground">ft</span>
              </div>
            ) : (
              <button
                onClick={(e) => { 
                  e.stopPropagation(); 
                  if (canEdit) {
                    setTempLength(String(Math.round(parseFloat(String(item.wireLengthFt)) || 0)));
                    setEditingLength(true);
                  }
                }}
                disabled={!canEdit}
                className={valueButtonClass}
                aria-label={isUpdating ? `Length in feet for ${item.name}` : undefined}
                aria-busy={isUpdating}
                data-testid={`text-length-${item.id}`}
              >
                <span className={valueChipClass}>
                  {isUpdating ? <Loader2 className="w-3 h-3 animate-spin" /> : `${Math.round(parseFloat(String(item.wireLengthFt)) || 0)} ft`}
                </span>
              </button>
            )
          )}


          {item.category === "consumable" && item.sundryTrackingMode !== "quantity" && (
            <Badge
              variant="secondary"
              onClick={(e) => { e.stopPropagation(); canEdit && handleStatusCycle(); }}
              className={cn(
                "capitalize flex-shrink-0 cursor-default border-0 max-md:mr-2",
                statusColors[item.consumableStatus as ConsumableStatus],
                canEdit && "cursor-pointer"
              )}
              data-testid={`button-status-${item.id}`}
            >
              {isUpdating ? (
                <Loader2 className="w-3 h-3 animate-spin mr-1" />
              ) : item.consumableStatus === "ordered" ? (
                <Truck className="w-3 h-3 mr-1" />
              ) : null}
              {item.consumableStatus}
            </Badge>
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
            {item.promisedQuantity} committed
            {promises.length > 0 && ` to ${promises[0].projectName}`}
            {promises.length > 1 && ` + ${promises.length - 1} more`}
          </p>
        )}
      </div>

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
