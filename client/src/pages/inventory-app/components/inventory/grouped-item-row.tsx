import { useState, useEffect, memo } from "react";
import { useMutation } from "@tanstack/react-query";
import { ChevronDown, ChevronRight, Pencil, Trash2, MoreVertical, GripVertical } from "lucide-react";
import { Badge } from "@/pages/inventory-app/components/ui/badge";
import { Button } from "@/pages/inventory-app/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/pages/inventory-app/components/ui/dialog";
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
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/pages/inventory-app/components/ui/dropdown-menu";
import { Input } from "@/pages/inventory-app/components/ui/input";
import { Label } from "@/pages/inventory-app/components/ui/label";
import { ItemRow } from "./item-row";
import { cn } from "@/pages/inventory-app/lib/utils";
import { useLock } from "@/pages/inventory-app/lib/edit-mode";
import { apiRequest, queryClient } from "@/pages/inventory-app/lib/queryClient";
import { useToast } from "@/pages/inventory-app/hooks/use-toast";
import type { Item } from "@shared/schema/inventory";

interface GroupedItemRowProps {
  groupName: string;
  groupId?: string;
  folderId?: string;
  items: Item[];
  onEdit?: (item: Item) => void;
  onDuplicate?: (item: Item) => Promise<void>;
  onMove?: (item: Item) => void;
  onItemClick?: (item: Item) => void;
  selectable?: boolean;
  selectedIds?: Set<string>;
  onSelectChange?: (itemId: string, selected: boolean) => void;
  isDropTarget?: boolean;
  onDragOver?: (e: React.DragEvent) => void;
  onDragLeave?: (e: React.DragEvent) => void;
  onDrop?: (e: React.DragEvent) => void;
  onItemDragStart?: (item: Item) => void;
  onItemDragEnd?: () => void;
  // Touch drag handlers from parent for ungrouping
  onParentTouchDragOver?: (targetId: string, targetType: string) => void;
  onParentTouchDrop?: (targetId: string, targetType: string) => void;
  // Group reordering props
  draggable?: boolean;
  isDragTarget?: boolean;
  isGroupBeingDragged?: boolean; // true when any group is being dragged (vs an item)
  onGroupDragStart?: () => void;
  onGroupDragEnd?: () => void;
  onGroupDragOver?: () => void;
  onGroupDrop?: () => void;
  // Expansion control
  defaultExpanded?: boolean;
  highlightItemId?: string;
  hideDragHandle?: boolean;
}

export const GroupedItemRow = memo(function GroupedItemRow({ groupName, groupId, folderId, items = [], onEdit, onDuplicate, onMove, onItemClick, selectable, selectedIds, onSelectChange, isDropTarget, onDragOver, onDragLeave, onDrop, onItemDragStart, onItemDragEnd, onParentTouchDragOver, onParentTouchDrop, draggable, isDragTarget, isGroupBeingDragged, onGroupDragStart, onGroupDragEnd, onGroupDragOver, onGroupDrop, defaultExpanded, highlightItemId, hideDragHandle }: GroupedItemRowProps) {
  const [expanded, setExpanded] = useState(defaultExpanded ?? false);
  
  // Auto-expand when a highlighted item is in this group
  useEffect(() => {
    if (highlightItemId && items.some(item => item.id === highlightItemId)) {
      setExpanded(true);
    }
  }, [highlightItemId, items]);
  
  const [renameOpen, setRenameOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [newGroupName, setNewGroupName] = useState(groupName);
  const [draggedItemInGroup, setDraggedItemInGroup] = useState<Item | null>(null);
  const [dropTargetItemId, setDropTargetItemId] = useState<string | null>(null);
  const { isLocked, resetTimer } = useLock();
  const { toast } = useToast();

  const safeItems = items || [];
  const isAllWire = safeItems.length > 0 && safeItems.every(item => item.category === "wire");
  const itemCount = safeItems.length;

  const renameGroupMutation = useMutation({
    mutationFn: async (newName: string) => {
      const updates = safeItems.map((item) =>
        apiRequest("PATCH", `/api/items/${item.id}`, { groupName: newName })
      );
      await Promise.all(updates);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/items"] });
      resetTimer();
      setRenameOpen(false);
    },
    onError: (error: any) => {
      toast({
        title: "Rename failed",
        description: error.message,
        variant: "destructive",
      });
    },
  });

  const deleteGroupMutation = useMutation({
    mutationFn: async () => {
      // First ungroup all items
      const updates = safeItems.map((item) =>
        apiRequest("PATCH", `/api/items/${item.id}`, { groupName: null, groupId: null })
      );
      await Promise.all(updates);
      
      // Then delete the folder group record if we have the ID
      if (groupId) {
        await apiRequest("DELETE", `/api/folder-groups/${groupId}`);
      }
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/items"] });
      queryClient.invalidateQueries({ queryKey: ["/api/folder-groups"] });
      resetTimer();
    },
    onError: (error: any) => {
      toast({
        title: "Delete failed",
        description: error.message,
        variant: "destructive",
      });
    },
  });

  const reorderItemsMutation = useMutation({
    mutationFn: async ({ draggedId, targetId }: { draggedId: string; targetId: string }) => {
      const draggedIndex = safeItems.findIndex(i => i.id === draggedId);
      const targetIndex = safeItems.findIndex(i => i.id === targetId);
      
      if (draggedIndex === -1 || targetIndex === -1) return;
      
      // Calculate new order - reorder items within the group
      const newItems = [...safeItems];
      const [removed] = newItems.splice(draggedIndex, 1);
      newItems.splice(targetIndex, 0, removed);
      
      // Update sortOrder for all affected items
      const updates = newItems.map((item, index) => 
        apiRequest("PATCH", `/api/items/${item.id}`, { sortOrder: index })
      );
      await Promise.all(updates);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/items"] });
      resetTimer();
    },
    onError: (error: any) => {
      toast({
        title: "Reorder failed",
        description: error.message,
        variant: "destructive",
      });
    },
  });

  const handleItemDragStartInGroup = (item: Item) => {
    setDraggedItemInGroup(item);
    onItemDragStart?.(item);
  };

  const handleItemDragEndInGroup = () => {
    setDraggedItemInGroup(null);
    setDropTargetItemId(null);
    onItemDragEnd?.();
  };

  const handleItemDragOverInGroup = (targetItem: Item) => {
    if (draggedItemInGroup && draggedItemInGroup.id !== targetItem.id) {
      setDropTargetItemId(targetItem.id);
    }
  };

  const handleItemDropInGroup = (targetItem: Item) => {
    if (draggedItemInGroup && draggedItemInGroup.id !== targetItem.id) {
      reorderItemsMutation.mutate({
        draggedId: draggedItemInGroup.id,
        targetId: targetItem.id,
      });
    }
    setDraggedItemInGroup(null);
    setDropTargetItemId(null);
  };

  const handleRename = () => {
    if (newGroupName.trim() && newGroupName !== groupName) {
      renameGroupMutation.mutate(newGroupName.trim());
    } else {
      setRenameOpen(false);
    }
  };

  const handleDeleteGroup = () => {
    deleteGroupMutation.mutate();
    setDeleteOpen(false);
  };

  const handleRenameClick = () => {
    setNewGroupName(groupName);
    setRenameOpen(true);
  };

  // Touch drag handlers for items within the group
  const handleTouchDragOverInGroup = (targetId: string, targetType: string) => {
    if (targetType === 'item' && draggedItemInGroup) {
      const targetItem = safeItems.find(i => i.id === targetId);
      if (targetItem && targetItem.id !== draggedItemInGroup.id) {
        setDropTargetItemId(targetItem.id);
      }
    } else if (targetType === 'ungrouped' || targetType === 'group') {
      // Forward to parent for ungrouping or moving to another group
      onParentTouchDragOver?.(targetId, targetType);
    }
  };

  const handleTouchDropInGroup = (targetId: string, targetType: string) => {
    if (targetType === 'item' && draggedItemInGroup) {
      const targetItem = safeItems.find(i => i.id === targetId);
      if (targetItem && targetItem.id !== draggedItemInGroup.id) {
        reorderItemsMutation.mutate({
          draggedId: draggedItemInGroup.id,
          targetId: targetItem.id,
        });
      }
    } else if (targetType === 'ungrouped' || targetType === 'group') {
      // Forward to parent for ungrouping or moving to another group
      onParentTouchDrop?.(targetId, targetType);
    }
    setDraggedItemInGroup(null);
    setDropTargetItemId(null);
  };

  return (
    <div className="space-y-1">
      <div
        className={cn(
          "flex items-center gap-2 w-full px-3 min-h-[36px] rounded-md transition-colors",
          "hover:bg-muted/50",
          isDropTarget && "bg-primary/10 ring-1 ring-primary",
          isDragTarget && "bg-primary/20 border-primary/50"
        )}
        data-drop-target="true"
        data-drop-id={groupName}
        data-drop-type="group"
        onDragOver={(e) => {
          e.preventDefault();
          if (isGroupBeingDragged && onGroupDragOver) {
            e.stopPropagation();
            onGroupDragOver();
          } else if (onDragOver) {
            onDragOver(e);
          }
        }}
        onDragLeave={onDragLeave}
        onDrop={(e) => {
          e.preventDefault();
          if (isGroupBeingDragged && onGroupDrop) {
            e.stopPropagation();
            onGroupDrop();
          } else if (onDrop) {
            onDrop(e);
          }
        }}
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
              onGroupDragStart?.();
            }}
            onDragEnd={() => onGroupDragEnd?.()}
            className="cursor-grab active:cursor-grabbing"
          >
            <GripVertical 
              className="w-4 h-4 text-muted-foreground" 
              data-testid={`drag-handle-group-${groupName.replace(/\s+/g, '-').toLowerCase()}`}
            />
          </div>
        </div>
        <button
          onClick={() => setExpanded(!expanded)}
          className="flex items-center gap-2 flex-1 text-left min-w-0"
          data-testid={`button-group-${groupName.replace(/\s+/g, '-').toLowerCase()}`}
        >
          {expanded ? (
            <ChevronDown className="w-4 h-4 flex-shrink-0 text-muted-foreground" />
          ) : (
            <ChevronRight className="w-4 h-4 flex-shrink-0 text-muted-foreground" />
          )}

          <span className="flex-1 font-semibold text-sm truncate">
            {groupName}
          </span>
        </button>

        {/* Menu button - CSS transition for better performance */}
        <div
          className={cn(
            "overflow-hidden flex-shrink-0 transition-all duration-200 ease-out",
            !isLocked ? "w-7 opacity-100" : "w-0 opacity-0 -ml-2"
          )}
        >
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                variant="ghost"
                size="sm"
                className="h-7 w-7 min-h-0 p-0"
                onClick={(e) => e.stopPropagation()}
                data-testid={`button-group-menu-${groupName.replace(/\s+/g, '-').toLowerCase()}`}
              >
                <MoreVertical className="w-4 h-4" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem
                onClick={handleRenameClick}
                data-testid={`button-rename-group-${groupName.replace(/\s+/g, '-').toLowerCase()}`}
              >
                <Pencil className="w-4 h-4 mr-2" />
                Rename Group
              </DropdownMenuItem>
              <DropdownMenuItem
                onClick={() => setDeleteOpen(true)}
                className="text-destructive"
                data-testid={`button-delete-group-${groupName.replace(/\s+/g, '-').toLowerCase()}`}
              >
                <Trash2 className="w-4 h-4 mr-2" />
                Delete Group
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>

      {expanded && (
        <div className="space-y-1">
          {safeItems.map((item) => (
            <div
              key={item.id}
              onClick={(e) => {
                // Don't navigate if clicking on interactive elements
                const target = e.target as HTMLElement;
                const isInteractiveElement = target.closest('button') || target.closest('input') || target.closest('[data-interactive]');
                if (!selectable && !isInteractiveElement && onItemClick) {
                  onItemClick(item);
                }
              }}
              className={!selectable && onItemClick ? "cursor-pointer" : undefined}
            >
              <ItemRow 
                item={item} 
                onEdit={onEdit}
                onDuplicate={onDuplicate}
                onMove={onMove}
                selectable={selectable}
                selected={selectedIds?.has(item.id)}
                onSelectChange={(selected) => onSelectChange?.(item.id, selected)}
                draggable={!isLocked}
                onDragStart={handleItemDragStartInGroup}
                onDragEnd={handleItemDragEndInGroup}
                isDragTarget={dropTargetItemId === item.id}
                onDragOver={handleItemDragOverInGroup}
                onDrop={handleItemDropInGroup}
                onTouchDragOver={handleTouchDragOverInGroup}
                onTouchDrop={handleTouchDropInGroup}
                isHighlighted={highlightItemId === item.id}
                hideDragHandle={hideDragHandle}
              />
            </div>
          ))}
        </div>
      )}

      <Dialog open={renameOpen} onOpenChange={setRenameOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Rename Group</DialogTitle>
            <DialogDescription>
              Enter a new name for this group of items.
            </DialogDescription>
          </DialogHeader>
          <div className="py-4">
            <Label htmlFor="group-name">Group Name</Label>
            <Input
              id="group-name"
              value={newGroupName}
              onChange={(e) => setNewGroupName(e.target.value)}
              placeholder="Enter group name"
              className="mt-2"
              data-testid="input-group-name"
            />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setRenameOpen(false)}>
              Cancel
            </Button>
            <Button
              onClick={handleRename}
              disabled={renameGroupMutation.isPending || !newGroupName.trim()}
              data-testid="button-save-group-name"
            >
              {renameGroupMutation.isPending ? "Saving..." : "Save"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <AlertDialog open={deleteOpen} onOpenChange={setDeleteOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete group?</AlertDialogTitle>
            <AlertDialogDescription>
              This will delete the group "{groupName}". Items in this group will be ungrouped but not deleted.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={handleDeleteGroup}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              data-testid="button-confirm-delete-group"
            >
              {deleteGroupMutation.isPending ? "Deleting..." : "Delete"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
});
