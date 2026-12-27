import { LayoutRow } from '@/components/ui/layout-stack';
import { useState, useMemo, useEffect } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import { Loader2, ArrowRight, MapPin, Folder, Layers, Hash, Minus, Plus } from "lucide-react";
import { queryClient, apiRequest, inventoryFetch } from "@/pages/inventory-app/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import type { Location, Folder as FolderType, FolderGroup, Item } from "@shared/schema/inventory";

interface MoveItemsModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  itemIds: string[];
  currentFolderId: string;
  onSuccess?: () => void;
}

function buildFolderPath(folder: FolderType, allFolders: FolderType[]): string {
  const path: string[] = [folder.name];
  let current = folder;
  
  while (current.parentFolderId) {
    const parent = allFolders.find(f => f.id === current.parentFolderId);
    if (parent) {
      path.unshift(parent.name);
      current = parent;
    } else {
      break;
    }
  }
  
  return path.join(" / ");
}

export function MoveItemsModal({ 
  open, 
  onOpenChange, 
  itemIds, 
  currentFolderId,
  onSuccess 
}: MoveItemsModalProps) {
  const { toast } = useToast();
  const [selectedLocationId, setSelectedLocationId] = useState<string>("");
  const [selectedFolderId, setSelectedFolderId] = useState<string>("");
  const [selectedGroupId, setSelectedGroupId] = useState<string>("none");
  const [moveQuantity, setMoveQuantity] = useState<number>(1);
  
  const isSingleItem = itemIds.length === 1;
  const singleItemId = isSingleItem ? itemIds[0] : null;
  
  const { data: singleItem } = useQuery<Item>({
    queryKey: [`/api/items/${singleItemId}`],
    enabled: open && isSingleItem && !!singleItemId,
  });
  
  const itemMaxQuantity = singleItem?.quantity ?? 1;
  // Show quantity selector for any single equipment item with quantity (even qty=1 shows but is disabled)
  const showQuantitySelector = isSingleItem && singleItem?.category === "equipment" && itemMaxQuantity >= 1;
  
  // Reset state when modal closes or opens
  useEffect(() => {
    if (!open) {
      setSelectedLocationId("");
      setSelectedFolderId("");
      setSelectedGroupId("none");
      setMoveQuantity(1);
    }
  }, [open]);
  
  // Set initial quantity when item loads
  useEffect(() => {
    if (singleItem?.quantity && singleItem.quantity > 0) {
      setMoveQuantity(singleItem.quantity);
    }
  }, [singleItem?.quantity]);

  const { data: locations, isLoading: locationsLoading } = useQuery<Location[]>({
    queryKey: ["/api/locations"],
    enabled: open,
  });

  const { data: allFolders, isLoading: foldersLoading } = useQuery<FolderType[]>({
    queryKey: ["/api/folders/all"],
    enabled: open,
  });

  const folders = useMemo(() => {
    if (!allFolders || !selectedLocationId) return [];
    return allFolders.filter(f => f.locationId === selectedLocationId);
  }, [allFolders, selectedLocationId]);

  const foldersWithPaths = useMemo(() => {
    return folders.map(folder => ({
      ...folder,
      displayPath: buildFolderPath(folder, folders),
    })).sort((a, b) => a.displayPath.localeCompare(b.displayPath));
  }, [folders]);

  const { data: folderGroups, isLoading: groupsLoading } = useQuery<FolderGroup[]>({
    queryKey: ["/api/folder-groups", { folderId: selectedFolderId }],
    queryFn: async () => {
      const response = await inventoryFetch(`/api/folder-groups?folderId=${selectedFolderId}`, {
        credentials: "include",
      });
      if (!response.ok) throw new Error("Failed to fetch groups");
      return response.json();
    },
    enabled: open && !!selectedFolderId,
  });

  const moveMutation = useMutation({
    mutationFn: async () => {
      const payload: {
        itemIds: string[];
        targetFolderId: string;
        targetGroupId?: string;
        quantity?: number;
      } = {
        itemIds: itemIds,
        targetFolderId: selectedFolderId,
        targetGroupId: selectedGroupId !== "none" ? selectedGroupId : undefined,
      };
      
      if (showQuantitySelector && moveQuantity < itemMaxQuantity) {
        payload.quantity = moveQuantity;
      }
      
      const response = await apiRequest("POST", "/api/items/move", payload);
      return response.json();
    },
    onSuccess: (data: { movedItems?: string[]; message?: string; splitCreated?: boolean }) => {
      const movedCount = data.movedItems?.length || itemIds.length;
      const description = data.splitCreated 
        ? `Moved ${moveQuantity} of ${itemMaxQuantity} to destination`
        : `Successfully moved ${movedCount} item${movedCount !== 1 ? 's' : ''}`;
      toast({
        title: "Items moved",
        description,
      });
      queryClient.invalidateQueries({ queryKey: ["/api/items"] });
      queryClient.invalidateQueries({ queryKey: ["/api/items/search"] });
      queryClient.invalidateQueries({ queryKey: ["/api/folder-groups"] });
      onOpenChange(false);
      onSuccess?.();
    },
    onError: (error: Error) => {
      toast({
        title: "Failed to move items",
        description: error.message,
        variant: "destructive",
      });
    },
  });

  const handleLocationChange = (locationId: string) => {
    setSelectedLocationId(locationId);
    setSelectedFolderId("");
    setSelectedGroupId("none");
  };

  const handleFolderChange = (folderId: string) => {
    setSelectedFolderId(folderId);
    setSelectedGroupId("none");
  };

  const handleMove = () => {
    if (!selectedFolderId) {
      toast({
        title: "Select a folder",
        description: "Please select a destination folder",
        variant: "destructive",
      });
      return;
    }
    
    moveMutation.mutate();
  };

  const handleClose = () => {
    setSelectedLocationId("");
    setSelectedFolderId("");
    setSelectedGroupId("none");
    onOpenChange(false);
  };

  const availableFolders = foldersWithPaths;

  return (
    <Dialog open={open} onOpenChange={handleClose}>
      <DialogContent className="max-w-[calc(100vw-2rem)] sm:max-w-sm">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <ArrowRight className="w-4 h-4" />
            Move {itemIds.length} item{itemIds.length !== 1 ? "s" : ""}
          </DialogTitle>
        </DialogHeader>

        <div className="space-y-6 py-4">
          <div className="space-y-2">
            <Label className="flex items-center gap-2">
              <MapPin className="w-4 h-4 text-muted-foreground" />
              Destination Location
            </Label>
            <Select
              value={selectedLocationId}
              onValueChange={handleLocationChange}
              disabled={locationsLoading}
            >
              <SelectTrigger aria-label="Destination location" data-testid="select-move-location">
                <SelectValue placeholder="Select a location..." />
              </SelectTrigger>
              <SelectContent>
                {locations?.map((location) => (
                  <SelectItem 
                    key={location.id} 
                    value={location.id}
                    data-testid={`select-location-${location.id}`}
                  >
                    {location.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          {selectedLocationId && (
            <div className="space-y-2">
              <Label className="flex items-center gap-2">
                <Folder className="w-4 h-4 text-muted-foreground" />
                Destination Folder
              </Label>
              <Select
                value={selectedFolderId}
                onValueChange={handleFolderChange}
                disabled={foldersLoading}
              >
                <SelectTrigger aria-label="Destination folder" data-testid="select-move-folder">
                  <SelectValue placeholder={foldersLoading ? "Loading folders..." : "Select a folder..."} />
                </SelectTrigger>
                <SelectContent>
                  {availableFolders.length === 0 ? (
                    <div className="px-2 py-1.5 text-sm text-muted-foreground">
                      No folders available
                    </div>
                  ) : (
                    availableFolders.map((folder) => (
                      <SelectItem 
                        key={folder.id} 
                        value={folder.id}
                        data-testid={`select-folder-${folder.id}`}
                      >
                        {folder.displayPath}
                      </SelectItem>
                    ))
                  )}
                </SelectContent>
              </Select>
            </div>
          )}

          {selectedFolderId && (
            <div className="space-y-2">
              <Label className="flex items-center gap-2">
                <Layers className="w-4 h-4 text-muted-foreground" />
                Group (Optional)
              </Label>
              <Select
                value={selectedGroupId}
                onValueChange={setSelectedGroupId}
                disabled={groupsLoading}
              >
                <SelectTrigger aria-label="Group (optional)" data-testid="select-move-group">
                  <SelectValue placeholder={groupsLoading ? "Loading groups..." : "No group"} />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="none" data-testid="select-group-none">
                    No group
                  </SelectItem>
                  {folderGroups?.map((group) => (
                    <SelectItem 
                      key={group.id} 
                      value={group.id}
                      data-testid={`select-group-${group.id}`}
                    >
                      {group.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}

          {showQuantitySelector && (
            <div className="space-y-2">
              <Label className="flex items-center gap-2">
                <Hash className="w-4 h-4 text-muted-foreground" />
                Quantity to Move
              </Label>
              <LayoutRow wrap={false}>
                <Button
                  type="button"
                  variant="outline"
                  size="icon"
                  onClick={() => setMoveQuantity(Math.max(1, moveQuantity - 1))}
                  disabled={moveQuantity <= 1}
                  aria-label="Decrease quantity"
                  data-testid="button-quantity-decrease"
                >
                  <Minus className="w-4 h-4" />
                </Button>
                <Input
                  type="number"
                  min={1}
                  max={itemMaxQuantity}
                  value={moveQuantity}
                  onChange={(e) => {
                    const val = parseInt(e.target.value) || 1;
                    setMoveQuantity(Math.min(Math.max(1, val), itemMaxQuantity));
                  }}
                  className="text-center flex-1"
                  aria-label="Quantity to move"
                  data-testid="input-move-quantity"
                />
                <Button
                  type="button"
                  variant="outline"
                  size="icon"
                  onClick={() => setMoveQuantity(Math.min(itemMaxQuantity, moveQuantity + 1))}
                  disabled={moveQuantity >= itemMaxQuantity}
                  aria-label="Increase quantity"
                  data-testid="button-quantity-increase"
                >
                  <Plus className="w-4 h-4" />
                </Button>
              </LayoutRow>
              <p className="text-xs text-muted-foreground">
                Moving {moveQuantity} of {itemMaxQuantity} total
              </p>
            </div>
          )}
        </div>

        <DialogFooter layout="compact">
          <Button
            variant="outline"
            onClick={handleClose}
            disabled={moveMutation.isPending}
            className="flex-1 sm:flex-none"
            data-testid="button-cancel-move"
          >
            Cancel
          </Button>
          <Button
            onClick={handleMove}
            disabled={!selectedFolderId || moveMutation.isPending}
            className="flex-1 sm:flex-none"
            data-testid="button-confirm-move"
          >
            {moveMutation.isPending ? (
              <>
                <Loader2 className="w-4 h-4 mr-2 animate-spin" />
                Moving...
              </>
            ) : (
              "Move Items"
            )}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
