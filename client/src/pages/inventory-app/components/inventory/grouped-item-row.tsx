import { useState, useEffect, memo } from "react";
import { useMutation } from "@tanstack/react-query";
import { ChevronDown, ChevronRight, Pencil, Trash2, MoreVertical, GripVertical } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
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
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ItemRow } from "./item-row";
import { cn } from "@/pages/inventory-app/lib/utils";
import { useAuth } from "@/pages/inventory-app/lib/auth";
import { apiRequest, queryClient } from "@/pages/inventory-app/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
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
  filterKey?: string;
  highlightItemId?: string;
  hideDragHandle?: boolean;
}

export const GroupedItemRow = memo(function GroupedItemRow({ groupName, groupId, folderId, items = [], onEdit, onDuplicate, onMove, onItemClick, selectable, selectedIds, onSelectChange, isDropTarget, onDragOver, onDragLeave, onDrop, onItemDragStart, onItemDragEnd, onParentTouchDragOver, onParentTouchDrop, draggable, isDragTarget, isGroupBeingDragged, onGroupDragStart, onGroupDragEnd, onGroupDragOver, onGroupDrop, defaultExpanded, filterKey, highlightItemId, hideDragHandle }: GroupedItemRowProps) {
  const [expandedNormally, setExpanded] = useState(defaultExpanded ?? false);
  // Show hits immediately, without changing the unfiltered group’s disclosure state.
  const [collapsedFilter, setCollapsedFilter] = useState<string>();
  useEffect(() => setCollapsedFilter(undefined), [filterKey]);
  const expanded = filterKey ? collapsedFilter !== filterKey : expandedNormally;
  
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
  const { user } = useAuth();
  const canEdit = user?.role !== "viewer";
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
    <div>
      <div
        className={cn(
          "flex items-center gap-2 w-full px-3 max-md:pl-1 max-md:pr-0 min-h-[40px] rounded-lg transition-colors",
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
          aria-expanded={expanded}
          onClick={() => filterKey ? setCollapsedFilter(expanded ? filterKey : undefined) : setExpanded(!expanded)}
          className="flex min-h-10 items-center gap-2 max-md:gap-1 flex-1 text-left min-w-0"
          data-testid={`button-group-${groupName.replace(/\s+/g, '-').toLowerCase()}`}
        >
          {expanded ? (
            <ChevronDown className="w-4 h-4 flex-shrink-0 text-muted-foreground" />
          ) : (
            <ChevronRight className="w-4 h-4 flex-shrink-0 text-muted-foreground" />
          )}

          <span className="min-w-0 flex-1 font-semibold text-sm break-words">
            {groupName}
          </span>
          <span className="shrink-0 text-xs tabular-nums text-muted-foreground">{itemCount}</span>
        </button>

        {/* Menu button - CSS transition for better performance */}
        <div
          className={cn(
            "overflow-hidden flex-shrink-0 transition-all duration-200 ease-out",
            canEdit ? "w-7 max-md:w-10 opacity-100" : "w-0 opacity-0 -ml-2"
          )}
        >
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                variant="ghost"
                size="sm"
                className="h-7 w-7 min-h-0 p-0 max-md:size-10"
                onClick={(e) => e.stopPropagation()}
                aria-label={`More actions for ${groupName}`}
                  data-testid={`button-group-menu-${groupName.replace(/\s+/g, '-').toLowerCase()}`}
              >
                <MoreVertical className="w-4 h-4 text-muted-foreground" />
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
        <div className="ml-6 border-l border-border/60 pl-1 max-md:ml-3 max-md:pl-0">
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
                onLocate={onItemClick ? () => onItemClick(item) : undefined}
                onDuplicate={onDuplicate}
                onMove={onMove}
                selectable={selectable}
                selected={selectedIds?.has(item.id)}
                onSelectChange={(selected) => onSelectChange?.(item.id, selected)}
                draggable={canEdit && !!selectable && !hideDragHandle}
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
