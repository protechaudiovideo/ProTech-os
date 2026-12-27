import { LayoutRow } from '@/components/ui/layout-stack';
import { useState, useRef, useEffect } from "react";
import { useMutation } from "@tanstack/react-query";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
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
  Dialog,
  DialogContent,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Package,
  Minus,
  Plus,
  MoreHorizontal,
  Trash2,
  Loader2,
  Camera,
  ImageIcon,
  X,
  ScanLine,
  GripVertical,
  Check,
  Truck,
} from "lucide-react";
import { Checkbox } from "@/components/ui/checkbox";
import { useAuth } from "@/pages/inventory-app/lib/auth";
import { useDragDrop } from "@/pages/inventory-app/lib/drag-drop";
import { queryClient, apiRequest, inventoryFetch, inventoryUrl } from "@/pages/inventory-app/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import { cn } from "@/pages/inventory-app/lib/utils";
import type { Item, ConsumableStatus } from "@shared/schema/inventory";

const statusColors: Record<ConsumableStatus, string> = {
  filled: "bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border-emerald-500/20",
  good: "bg-blue-500/10 text-blue-600 dark:text-blue-400 border-blue-500/20",
  mid: "bg-amber-500/10 text-amber-600 dark:text-amber-400 border-amber-500/20",
  low: "bg-orange-500/10 text-orange-600 dark:text-orange-400 border-orange-500/20",
  empty: "bg-red-500/10 text-red-600 dark:text-red-400 border-red-500/20",
  ordered: "bg-yellow-500/10 text-yellow-600 dark:text-yellow-400 border-yellow-500/20",
};

const statusOrder: ConsumableStatus[] = ["ordered", "filled", "good", "mid", "low", "empty"];

interface ItemCardProps {
  item: Item;
  selectable?: boolean;
  selected?: boolean;
  onSelectChange?: (selected: boolean) => void;
  hideProjectStatus?: boolean;
}

export function ItemCard({ item, selectable, selected, onSelectChange, hideProjectStatus }: ItemCardProps) {
  const { user } = useAuth();
  const { toast } = useToast();
  const { setDraggedItem, isDragging, draggedItem } = useDragDrop();
  const canEdit = user?.role !== "viewer";
  const [isBeingDragged, setIsBeingDragged] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [editingQty, setEditingQty] = useState(false);
  const [tempQty, setTempQty] = useState(String(item.quantity || 0));
  const [pendingQty, setPendingQty] = useState<number | null>(null);
  const qtyDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [editingLength, setEditingLength] = useState(false);
  const [tempLength, setTempLength] = useState(String(item.wireLengthFt || 0));
  const [imageViewOpen, setImageViewOpen] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [editingBarcode, setEditingBarcode] = useState(false);
  const [tempBarcode, setTempBarcode] = useState(item.barcode || "");
  const fileInputRef = useRef<HTMLInputElement>(null);

  const updateMutation = useMutation({
    mutationFn: async (updates: Partial<Item>) => {
      return apiRequest("PATCH", `/api/items/${item.id}`, updates);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/items"] });
      queryClient.invalidateQueries({ queryKey: ["/api/stats"] });
    },
    onError: (error) => {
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

  const handleQuantityChange = (delta: number) => {
    // Use pending quantity if there's one, otherwise use the item's current quantity
    const baseQty = pendingQty !== null ? pendingQty : (item.quantity || 0);
    const newQty = Math.max(0, baseQty + delta);

    if (Math.abs(delta) >= 10) {
      setTempQty(String(newQty));
      setEditingQty(true);
    } else {
      setPendingQty(newQty);

      // Clear existing debounce timer
      if (qtyDebounceRef.current) {
        clearTimeout(qtyDebounceRef.current);
      }

      // Set new debounce timer - send update after 1.5 seconds of no changes
      qtyDebounceRef.current = setTimeout(() => {
        updateMutation.mutate({ quantity: newQty });
        setPendingQty(null);
        qtyDebounceRef.current = null;
      }, 1500);
    }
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

  const handleQuantitySubmit = () => {
    const qty = parseInt(tempQty, 10);
    if (!isNaN(qty) && qty >= 0) {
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

  const handleBarcodeSubmit = () => {
    const barcode = tempBarcode.trim() || null;
    updateMutation.mutate(
      { barcode },
      {
        onSuccess: () => {
          setEditingBarcode(false);
        },
      }
    );
  };

  const handleImageUpload = async (file: File) => {
    setUploading(true);
    try {
      const formData = new FormData();
      formData.append("image", file);
      const res = await inventoryFetch(`/api/items/${item.id}/image`, {
        method: "POST",
        body: formData,
        credentials: "include",
      });
      if (!res.ok) {
        const error = await res.json();
        throw new Error(error.message || "Upload failed");
      }
      queryClient.invalidateQueries({ queryKey: ["/api/items"] });
    } catch (error: any) {
      toast({ title: "Upload failed", description: error.message, variant: "destructive" });
    } finally {
      setUploading(false);
    }
  };

  const handleImageDelete = async () => {
    try {
      const res = await inventoryFetch(`/api/items/${item.id}/image`, {
        method: "DELETE",
        credentials: "include",
      });
      if (!res.ok) throw new Error("Failed to delete image");
      queryClient.invalidateQueries({ queryKey: ["/api/items"] });
    } catch (error: any) {
      toast({ title: "Failed to remove image", description: error.message, variant: "destructive" });
    }
  };

  const isUpdating = updateMutation.isPending;

  const handleDragStart = (e: React.DragEvent) => {
    if (!canEdit) {
      e.preventDefault();
      return;
    }
    setDraggedItem(item);
    setIsBeingDragged(true);
    e.dataTransfer.effectAllowed = "move";
    e.dataTransfer.setData("text/plain", item.id);
  };

  const handleDragEnd = () => {
    setDraggedItem(null);
    setIsBeingDragged(false);
  };

  const handleCardClick = () => {
    if (selectable && onSelectChange) {
      onSelectChange(!selected);
    }
  };

  return (
    <>
      <Card
        className={cn(
          "hover-elevate transition-all",
          canEdit && !selectable && "cursor-grab",
          selectable && "cursor-pointer",
          isBeingDragged && "opacity-50 ring-2 ring-primary",
          selected && "ring-2 ring-primary bg-primary/5"
        )}
        data-testid={`card-item-${item.id}`}
        draggable={canEdit && !selectable}
        onDragStart={handleDragStart}
        onDragEnd={handleDragEnd}
        onClick={selectable ? handleCardClick : undefined}
      >
        <CardContent className="p-4 space-y-3">
          {/* Hidden file input */}
          <Input
            ref={fileInputRef}
            type="file"
            accept="image/jpeg,image/png,image/gif,image/webp"
            hidden
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) handleImageUpload(file);
              e.target.value = "";
            }}
            data-testid={`input-image-${item.id}`}
          />

          {/* Header */}
          <div className="flex items-start justify-between gap-2">
            <LayoutRow space="group" wrap={false}>
              {selectable ? (
                <div
                  className={cn(
                    "w-12 h-12 rounded-md flex items-center justify-center flex-shrink-0 transition-colors",
                    selected ? "bg-primary" : "bg-muted"
                  )}
                  data-testid={`checkbox-item-${item.id}`}
                >
                  {selected && <Check className="w-6 h-6 text-primary-foreground" />}
                </div>
              ) : (
              <Button surface="thumbnail" type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  item.imageUrl ? setImageViewOpen(true) : (canEdit && fileInputRef.current?.click());
                }}
                disabled={uploading}
                aria-label={uploading ? `Uploading photo for ${item.name}`
                  : item.imageUrl ? `View photo of ${item.name}`
                  : canEdit ? `Add photo for ${item.name}` : `No photo for ${item.name}`}
                className={cn(
                  "w-12 h-12 rounded-md bg-muted flex items-center justify-center flex-shrink-0 overflow-hidden relative",
                  canEdit && !item.imageUrl && "cursor-pointer hover:bg-muted/80"
                )}
                data-testid={`button-thumbnail-${item.id}`}
              >
                {uploading ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : item.imageUrl ? (
                  <img src={inventoryUrl(item.imageUrl)} alt={item.name} className="w-full h-full object-cover" />
                ) : (
                  <Package className="w-5 h-5 text-muted-foreground" />
                )}
              </Button>
              )}
              <div className="min-w-0">
                <div className="flex items-center gap-1.5">
                  {item.isOrdered && (
                    <Truck className="w-4 h-4 text-yellow-600 dark:text-yellow-400 flex-shrink-0" data-testid={`icon-ordered-${item.id}`} />
                  )}
                  <p className="font-medium break-words">{item.name}</p>
                </div>
                <div className="flex flex-wrap items-center gap-1 mt-0.5">
                  <Badge variant="outline" className="capitalize">
                    {item.category}
                  </Badge>
                  {item.tags?.slice(0, 2).map((tag) => (
                    <Badge key={tag} variant="secondary">
                      {tag}
                    </Badge>
                  ))}
                </div>
              </div>
            </LayoutRow>

            {canEdit && (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button variant="ghost" size="icon" className="flex-shrink-0" aria-label={`Actions for ${item.name}`} data-testid={`button-item-menu-${item.id}`}>
                    <MoreHorizontal className="w-4 h-4" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuItem onClick={() => fileInputRef.current?.click()}>
                    <Camera className="w-4 h-4 mr-2" />
                    {item.imageUrl ? "Change Photo" : "Add Photo"}
                  </DropdownMenuItem>
                  {item.imageUrl && (
                    <>
                      <DropdownMenuItem onClick={() => setImageViewOpen(true)}>
                        <ImageIcon className="w-4 h-4 mr-2" />
                        View Photo
                      </DropdownMenuItem>
                      <DropdownMenuItem onClick={handleImageDelete} tone="destructive">
                        <X className="w-4 h-4 mr-2" />
                        Remove Photo
                      </DropdownMenuItem>
                    </>
                  )}
                  <DropdownMenuItem onClick={() => { setTempBarcode(item.barcode || ""); setEditingBarcode(true); }} data-testid={`button-edit-barcode-${item.id}`}>
                    <ScanLine className="w-4 h-4 mr-2" />
                    {item.barcode ? "Edit Barcode" : "Add Barcode"}
                  </DropdownMenuItem>
                  <DropdownMenuItem onClick={() => setDeleteOpen(true)} tone="destructive">
                    <Trash2 className="w-4 h-4 mr-2" />
                    Delete Item
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            )}
          </div>

          {/* Controls based on category */}
          {(item.category === "device" || item.category === "equipment" || (item.category === "consumable" && item.sundryTrackingMode === "quantity")) && (
            <div className="flex items-center justify-center gap-3">
              <Button
                variant="outline"
                size="icon"
                disabled={!canEdit || isUpdating}
                onClick={() => handleQuantityChange(-1)}
                aria-label={`Decrease quantity for ${item.name}`}
                data-testid={`button-qty-minus-${item.id}`}
              >
                <Minus className="w-4 h-4" />
              </Button>

              {editingQty ? (
                <Input
                  type="number"
                  inputMode="numeric"
                  value={tempQty}
                  onChange={(e) => setTempQty(e.target.value)}
                  onBlur={handleQuantitySubmit}
                  onKeyDown={(e) => e.key === "Enter" && handleQuantitySubmit()}
                  density="prominent" className="w-20 text-center text-lg font-semibold tabular-nums"
                  autoFocus
                  aria-label={`Quantity for ${item.name}`}
                  data-testid={`input-qty-${item.id}`}
                />
              ) : (
                <Button surface="cell" type="button"
                  onClick={() => canEdit && setEditingQty(true)}
                  disabled={!canEdit}
                  className={cn(
                    "w-20 h-10 rounded-md text-xl font-bold tabular-nums transition-colors",
                    canEdit && "hover:bg-muted cursor-pointer"
                  )}
                  aria-label={isUpdating ? `Quantity for ${item.name}` : undefined}
                  aria-busy={isUpdating}
                  data-testid={`text-qty-${item.id}`}
                >
                  {isUpdating ? <Loader2 className="w-4 h-4 animate-spin mx-auto" /> : (pendingQty !== null ? pendingQty : item.quantity)}
                </Button>
              )}

              <Button
                variant="outline"
                size="icon"
                disabled={!canEdit || isUpdating}
                onClick={() => handleQuantityChange(1)}
                aria-label={`Increase quantity for ${item.name}`}
                data-testid={`button-qty-plus-${item.id}`}
              >
                <Plus className="w-4 h-4" />
              </Button>
            </div>
          )}

          {item.category === "wire" && (
            <div className="flex items-center justify-center gap-2">
              {editingLength ? (
                <LayoutRow wrap={false}>
                  <Input
                    type="number"
                    inputMode="numeric"
                    value={tempLength}
                    onChange={(e) => setTempLength(e.target.value)}
                    onBlur={handleLengthSubmit}
                    onKeyDown={(e) => e.key === "Enter" && handleLengthSubmit()}
                    density="prominent" className="w-24 text-center text-lg font-semibold tabular-nums"
                    autoFocus
                    aria-label={`Length in feet for ${item.name}`}
                    data-testid={`input-length-${item.id}`}
                  />
                  <span className="text-sm text-muted-foreground">ft</span>
                </LayoutRow>
              ) : (
                <Button surface="cell" type="button"
                  onClick={() => canEdit && setEditingLength(true)}
                  disabled={!canEdit}
                  className={cn(
                    "text-2xl font-bold tabular-nums transition-colors px-4 py-2 rounded-md",
                    canEdit && "hover:bg-muted cursor-pointer"
                  )}
                  aria-label={isUpdating ? `Length in feet for ${item.name}` : undefined}
                  aria-busy={isUpdating}
                  data-testid={`text-length-${item.id}`}
                >
                  {isUpdating ? <Loader2 className="w-4 h-4 animate-spin" /> : `${Math.round(parseFloat(String(item.wireLengthFt)) || 0)} ft`}
                </Button>
              )}
              {item.wireNotes && (
                <p className="text-xs text-muted-foreground mt-1">{item.wireNotes}</p>
              )}
            </div>
          )}

          {item.category === "consumable" && item.sundryTrackingMode !== "quantity" && (
            <div className="flex justify-center">
              <Button surface="status" type="button"
                onClick={() => canEdit && handleStatusCycle()}
                disabled={!canEdit || isUpdating}
                className={cn(
                  "px-4 py-2 rounded-full text-sm font-medium border transition-all flex items-center gap-1.5",
                  statusColors[item.consumableStatus as ConsumableStatus],
                  canEdit && "cursor-pointer hover:opacity-80"
                )}
                aria-label={isUpdating ? `Status for ${item.name}` : undefined}
                aria-busy={isUpdating}
                data-testid={`button-status-${item.id}`}
              >
                {isUpdating ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <>
                    {item.consumableStatus === "ordered" && <Truck className="w-4 h-4" />}
                    <span className="capitalize">{item.consumableStatus}</span>
                  </>
                )}
              </Button>
            </div>
          )}

          {item.projectStatus && !hideProjectStatus && (
            <div className="flex justify-center pt-1">
              <Badge
                variant="outline"
                className={cn(
                  "capitalize",
                  item.projectStatus === "inventory" && "border-blue-500 text-blue-600 dark:text-blue-400",
                  item.projectStatus === "locker" && "border-purple-500 text-purple-600 dark:text-purple-400",
                  item.projectStatus === "van" && "border-orange-500 text-orange-600 dark:text-orange-400",
                  item.projectStatus === "on_site" && "border-green-500 text-green-600 dark:text-green-400",
                )}
                data-testid={`badge-project-status-${item.id}`}
              >
                {item.projectStatus === "on_site" ? "On-Site" : item.projectStatus}
              </Badge>
            </div>
          )}

          {item.barcode && !editingBarcode && (
            <div className="flex items-center justify-center gap-1 pt-1">
              <ScanLine className="w-3 h-3 text-muted-foreground" />
              <span className="text-xs text-muted-foreground font-mono" data-testid={`text-barcode-${item.id}`}>
                {item.barcode}
              </span>
            </div>
          )}

          {editingBarcode && (
            <div className="pt-2 border-t space-y-2">
              <LayoutRow wrap={false}>
                <ScanLine className="w-4 h-4 text-muted-foreground flex-shrink-0" />
                <Input
                  type="text"
                  value={tempBarcode}
                  onChange={(e) => setTempBarcode(e.target.value)}
                  placeholder="Enter barcode or UPC..."
                  onKeyDown={(e) => e.key === "Enter" && handleBarcodeSubmit()}
                  className="flex-1"
                  autoFocus
                  aria-label={`Barcode for ${item.name}`}
                  data-testid={`input-barcode-${item.id}`}
                />
              </LayoutRow>
              <div className="flex gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => setEditingBarcode(false)}
                  className="flex-1"
                  data-testid={`button-cancel-barcode-${item.id}`}
                >
                  Cancel
                </Button>
                <Button
                  size="sm"
                  onClick={handleBarcodeSubmit}
                  disabled={isUpdating}
                  className="flex-1"
                  aria-label={isUpdating ? `Save barcode for ${item.name}` : undefined}
                  aria-busy={isUpdating}
                  data-testid={`button-save-barcode-${item.id}`}
                >
                  {isUpdating ? <Loader2 className="w-4 h-4 animate-spin" /> : "Save"}
                </Button>
              </div>
            </div>
          )}
        </CardContent>
      </Card>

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

      <Dialog open={imageViewOpen} onOpenChange={setImageViewOpen}>
        <DialogContent inset="none" className="sm:max-w-lg overflow-hidden">
          {item.imageUrl && (
            <div className="relative">
              <img
                src={inventoryUrl(item.imageUrl)}
                alt={item.name}
                className="w-full h-auto max-h-[80dvh] object-contain"
                data-testid={`img-fullview-${item.id}`}
              />
              <div className="absolute bottom-0 left-0 right-0 bg-gradient-to-t from-black/60 to-transparent p-4">
                <p className="text-white font-medium">{item.name}</p>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}
