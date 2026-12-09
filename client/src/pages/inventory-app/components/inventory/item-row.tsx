import { useState, useRef, useEffect, memo } from "react";
import { useMutation } from "@tanstack/react-query";
import { Button } from "@/pages/inventory-app/components/ui/button";
import { Badge } from "@/pages/inventory-app/components/ui/badge";
import { Input } from "@/pages/inventory-app/components/ui/input";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/pages/inventory-app/components/ui/dropdown-menu";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/pages/inventory-app/components/ui/alert-dialog";
import {
  Minus,
  Plus,
  MoreVertical,
  Trash2,
  Edit,
  Loader2,
  Check,
  GripVertical,
  Copy,
  Truck,
  FolderInput,
} from "lucide-react";
import { useLock, useEditMode } from "@/pages/inventory-app/lib/edit-mode";
import { useAuth } from "@/pages/inventory-app/lib/auth";
import { queryClient, apiRequest } from "@/pages/inventory-app/lib/queryClient";
import { useToast } from "@/pages/inventory-app/hooks/use-toast";
import { useLongPress } from "@/pages/inventory-app/hooks/use-long-press";
import { useTouchDrag } from "@/pages/inventory-app/hooks/use-touch-drag";
import { cn } from "@/pages/inventory-app/lib/utils";
import { Link } from "wouter";
import type { Item, ConsumableStatus } from "@shared/schema/inventory";
import type { ReservationFields } from "@shared/inventory/reserved-items";

type ReservationOriginFields = {
  reservedStatus: "reserved" | "under_review_origin_unknown" | null;
  reservedOriginLocationId: string | null;
  reservedOriginLocationName: string | null;
  reservedLocationLabel: string | null;
};

const statusColors: Record<ConsumableStatus, string> = {
  filled: "bg-emerald-500/20 text-emerald-700 dark:text-emerald-300",
  good: "bg-sky-500/20 text-sky-700 dark:text-sky-300",
  mid: "bg-amber-500/20 text-amber-700 dark:text-amber-300",
  low: "bg-orange-500/20 text-orange-700 dark:text-orange-300",
  empty: "bg-red-500/20 text-red-700 dark:text-red-300",
  ordered: "bg-yellow-500/20 text-yellow-700 dark:text-yellow-300",
};

const statusOrder: ConsumableStatus[] = ["ordered", "filled", "good", "mid", "low", "empty"];

interface ItemRowProps {
  item: Item & Partial<ReservationFields> & Partial<ReservationOriginFields>;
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
  const { isLocked, resetTimer, addPendingAlert, addPendingAuditLog } = useLock();
  const { enableEditMode } = useEditMode();
  const { user } = useAuth();
  const { toast } = useToast();
  const canEdit = user?.role !== "viewer";
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [editingQty, setEditingQty] = useState(false);
  const [tempQty, setTempQty] = useState(String(item.quantity || 0));
  const [pendingQty, setPendingQty] = useState<number | null>(null);
  const qtyDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [editingLength, setEditingLength] = useState(false);
  const [tempLength, setTempLength] = useState(String(Math.round(parseFloat(String(item.wireLengthFt)) || 0)));
  const [isScrolling, setIsScrolling] = useState(false);
  const [scrollDistance, setScrollDistance] = useState(0);
  const textRef = useRef<HTMLParagraphElement>(null);
  const rowRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (isHighlighted && rowRef.current) {
      rowRef.current.scrollIntoView({ behavior: "smooth", block: "center" });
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
      if (canEdit && isLocked) {
        enableEditMode();
      }
    },
  });

  const updateMutation = useMutation({
    mutationFn: async (updates: Partial<Item>) => {
      // Defer alerts and skip audit log when in edit mode (unlocked)
      const payload = { ...updates, deferAlerts: !isLocked, skipAuditLog: !isLocked };
      const response = await apiRequest("PATCH", `/api/items/${item.id}`, payload);
      return response.json();
    },
    onMutate: (updates: Partial<Item>) => {
      // Track changes for audit log when in edit mode
      if (!isLocked) {
        addPendingAuditLog({
          itemId: item.id,
          itemName: item.name,
          folderId: item.folderId,
          beforeState: { ...item },
          afterState: updates,
        });
      }
    },
    onSuccess: (data: any) => {
      queryClient.invalidateQueries({ queryKey: ["/api/items"] });
      queryClient.invalidateQueries({ queryKey: ["/api/items/search"], exact: false });
      queryClient.invalidateQueries({ queryKey: ["/api/stats"] });
      resetTimer();
      
      // Queue any pending alerts returned from the server
      if (data?.pendingAlerts && Array.isArray(data.pendingAlerts)) {
        for (const alert of data.pendingAlerts) {
          addPendingAlert({
            itemId: item.id,
            itemName: item.name,
            alertType: alert.alertType,
            status: alert.status,
            locationPath: alert.locationPath,
          });
        }
      }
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
        resetTimer();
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

  const handleRowClick = () => {
    if (selectable && onSelectChange) {
      onSelectChange(!selected);
    }
  };

  return (
    <>
      <div
        ref={rowRef}
        className={cn(
          "flex items-center gap-2 px-3 min-h-[36px] rounded-md transition-colors border border-transparent overflow-hidden",
          "hover:bg-muted/50",
          selectable && "cursor-pointer",
          selected && "bg-blue-500/10 border-blue-500/30",
          isDragTarget && "bg-primary/20 border-primary/50",
          isHighlighted && "ring-2 ring-primary ring-offset-2 ring-offset-background bg-primary/10 animate-pulse"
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
        {...(canEdit && isLocked ? longPressHandlers : {})}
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
            <p 
              ref={textRef}
              className={cn(
                "text-sm font-medium min-w-0 whitespace-nowrap px-2 py-0.5 -ml-2 rounded transition-colors",
                !isScrolling && "truncate"
              )}
              style={isScrolling ? {
                animation: `marquee-scroll 3s ease-in-out forwards`,
                ['--scroll-distance' as string]: `-${scrollDistance}px`
              } : undefined}
              onClick={(e) => {
                // In selectable mode, let row's onClick handle selection
                if (selectable) {
                  return; // Don't stop propagation, let row handle it
                }
                e.stopPropagation();
                // When locked: scroll text if it overflows
                if (isLocked && textRef.current) {
                  const el = textRef.current;
                  const overflow = el.scrollWidth - el.clientWidth;
                  if (overflow > 0) {
                    setScrollDistance(overflow);
                    setIsScrolling(true);
                  }
                }
              }}
              onAnimationEnd={() => setIsScrolling(false)}
              data-testid={`text-name-${item.id}`}
            >
              {item.groupName && item.variantLabel ? item.variantLabel : item.name}
            </p>
          </div>
          {item.groupName && item.variantLabel && (
            <p className="text-xs text-muted-foreground truncate">{item.name}</p>
          )}
          {item.isReserved && (
            <div className="mt-0.5 flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1">
              {item.reservedLink ? (
                <Link
                  href={item.reservedLink}
                  className="inline-flex max-w-full items-center"
                  data-interactive="true"
                  onClick={(event) => event.stopPropagation()}
                >
                  <Badge variant="outline" className="max-w-full border-amber-600/40 bg-amber-500/10 px-1.5 py-0 text-[10px] text-amber-800 hover:bg-amber-500/20 dark:text-amber-200">
                    <span className="truncate">Reserved for {item.reservedProjectName || "Project"}</span>
                  </Badge>
                </Link>
              ) : (
                <Badge variant="outline" className="max-w-full border-amber-600/40 bg-amber-500/10 px-1.5 py-0 text-[10px] text-amber-800 dark:text-amber-200">
                  <span className="truncate">Reserved for {item.reservedProjectName || "Project"}</span>
                </Badge>
              )}
              <span className="text-[11px] text-muted-foreground">Not available</span>
              {item.reservedStatus === "under_review_origin_unknown" ? (
                <>
                  <span className="text-[11px] font-medium text-amber-800 dark:text-amber-200">Under review: origin unknown</span>
                  <Badge variant="outline" className="border-amber-600/30 px-1.5 py-0 text-[10px] font-normal text-amber-800 dark:text-amber-200">
                    Location unconfirmed
                  </Badge>
                </>
              ) : (item.reservedLocationLabel || item.reservedOriginLocationName) ? (
                <Badge variant="outline" className="max-w-full border-border/70 px-1.5 py-0 text-[10px] font-normal text-muted-foreground">
                  <span className="truncate">{item.reservedLocationLabel || item.reservedOriginLocationName}</span>
                </Badge>
              ) : null}
            </div>
          )}
        </div>

        {/* Trailing controls container - always flush right */}
        <div className="ml-auto flex items-center gap-2 flex-shrink-0">
          {(item.category === "device" || item.category === "equipment" || (item.category === "consumable" && item.sundryTrackingMode === "quantity")) && (
            <div className="flex items-center gap-1">
              <div
                className={cn(
                  "overflow-hidden transition-all duration-200 ease-out",
                  isLocked ? "w-0 opacity-0 -mr-1" : "w-7 opacity-100"
                )}
              >
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-7 w-7 min-h-0 p-0"
                  disabled={isUpdating}
                  onClick={(e) => { e.stopPropagation(); handleQuantityChange(-1); }}
                  data-testid={`button-qty-minus-${item.id}`}
                >
                  <Minus className="w-3 h-3" />
                </Button>
              </div>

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
                  className="w-14 h-7 text-center text-sm font-semibold tabular-nums"
                  autoFocus
                  data-testid={`input-qty-${item.id}`}
                />
              ) : (
                <button
                  onClick={(e) => { e.stopPropagation(); !isLocked && setEditingQty(true); }}
                  disabled={isLocked}
                  className={cn(
                    "px-2 py-0.5 min-w-[2rem] text-center rounded text-sm font-medium tabular-nums bg-secondary text-secondary-foreground transition-colors",
                    !isLocked && "hover:bg-muted cursor-pointer"
                  )}
                  data-testid={`text-qty-${item.id}`}
                >
                  {pendingQty !== null ? pendingQty : item.quantity}
                </button>
              )}

              <div
                className={cn(
                  "overflow-hidden transition-all duration-200 ease-out",
                  isLocked ? "w-0 opacity-0 -ml-1" : "w-7 opacity-100"
                )}
              >
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-7 w-7 min-h-0 p-0"
                  disabled={isUpdating}
                  onClick={(e) => { e.stopPropagation(); handleQuantityChange(1); }}
                  data-testid={`button-qty-plus-${item.id}`}
                >
                  <Plus className="w-3 h-3" />
                </Button>
              </div>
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
                  className="w-20 h-7 text-center text-sm font-semibold tabular-nums [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
                  autoFocus
                  data-testid={`input-length-${item.id}`}
                />
                <span className="text-xs text-muted-foreground">ft</span>
              </div>
            ) : (
              <button
                onClick={(e) => { 
                  e.stopPropagation(); 
                  if (!isLocked) {
                    setTempLength(String(Math.round(parseFloat(String(item.wireLengthFt)) || 0)));
                    setEditingLength(true);
                  }
                }}
                disabled={isLocked}
                className={cn(
                  "px-2 py-0.5 rounded text-sm font-medium tabular-nums bg-secondary text-secondary-foreground transition-colors whitespace-nowrap",
                  !isLocked && "hover:bg-muted cursor-pointer"
                )}
                data-testid={`text-length-${item.id}`}
              >
                {isUpdating ? <Loader2 className="w-3 h-3 animate-spin" /> : `${Math.round(parseFloat(String(item.wireLengthFt)) || 0)} ft`}
              </button>
            )
          )}


          {item.category === "consumable" && item.sundryTrackingMode !== "quantity" && (
            <Badge
              variant="secondary"
              onClick={(e) => { e.stopPropagation(); !isLocked && handleStatusCycle(); }}
              className={cn(
                "capitalize flex-shrink-0 cursor-default",
                statusColors[item.consumableStatus as ConsumableStatus],
                !isLocked && "cursor-pointer"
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
                "capitalize flex-shrink-0",
                item.projectStatus === "inventory" && "border-blue-500 text-blue-600 dark:text-blue-400",
                item.projectStatus === "locker" && "border-purple-500 text-purple-600 dark:text-purple-400",
                item.projectStatus === "van" && "border-orange-500 text-orange-600 dark:text-orange-400",
                item.projectStatus === "on_site" && "border-green-500 text-green-600 dark:text-green-400",
              )}
              data-testid={`badge-project-status-${item.id}`}
            >
              {item.projectStatus === "on_site" ? "On-Site" : item.projectStatus}
            </Badge>
          )}

          {/* Menu button - CSS transition for better performance */}
          <div
            className={cn(
              "overflow-hidden flex-shrink-0 transition-all duration-200 ease-out",
              (canEdit && !isLocked) ? "w-7 opacity-100" : "w-0 opacity-0 -ml-2"
            )}
          >
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button 
                  variant="ghost" 
                  size="sm"
                  className="h-7 w-7 min-h-0 p-0"
                  onClick={(e) => e.stopPropagation()}
                  data-testid={`button-item-menu-${item.id}`}
                >
                  <MoreVertical className="w-4 h-4" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                {onEdit && (
                  <DropdownMenuItem onClick={() => onEdit(item)} data-testid={`menu-edit-${item.id}`}>
                    <Edit className="w-4 h-4 mr-2" />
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
                <DropdownMenuItem onClick={() => setDeleteOpen(true)} className="text-destructive" data-testid={`menu-delete-${item.id}`}>
                  <Trash2 className="w-4 h-4 mr-2" />
                  Delete
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </div>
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
