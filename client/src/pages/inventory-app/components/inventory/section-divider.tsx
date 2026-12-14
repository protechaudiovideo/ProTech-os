import { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { motion } from "framer-motion";
import { GripVertical, Pencil, Trash2, MoreVertical, Check, X } from "lucide-react";
import { Button } from "@/pages/inventory-app/components/ui/button";
import { Input } from "@/pages/inventory-app/components/ui/input";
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
import { cn } from "@/pages/inventory-app/lib/utils";
import { useAuth } from "@/pages/inventory-app/lib/auth";
import { useSelection } from "@/pages/inventory-app/lib/selection-context";
import { apiRequest, queryClient } from "@/pages/inventory-app/lib/queryClient";
import { useToast } from "@/pages/inventory-app/hooks/use-toast";
import { useTouchDrag } from "@/pages/inventory-app/hooks/use-touch-drag";
import type { FolderSection } from "@shared/schema/inventory";

interface SectionDividerProps {
  section: FolderSection;
  draggable?: boolean;
  isDragTarget?: boolean;
  isItemDropTarget?: boolean;
  onDragStart?: () => void;
  onDragEnd?: () => void;
  onDragOver?: () => void;
  onDrop?: () => void;
  onItemDragOver?: (e: React.DragEvent) => void;
  onItemDragLeave?: (e: React.DragEvent) => void;
  onItemDrop?: (e: React.DragEvent) => void;
  hideDragHandle?: boolean;
}

export function SectionDivider({
  section,
  draggable,
  isDragTarget,
  isItemDropTarget,
  onDragStart,
  onDragEnd,
  onDragOver,
  onDrop,
  onItemDragOver,
  onItemDragLeave,
  onItemDrop,
  hideDragHandle,
}: SectionDividerProps) {
  const [isEditing, setIsEditing] = useState(false);
  const [editName, setEditName] = useState(section.name);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const { user } = useAuth();
  const { selectMode } = useSelection();
  // Renaming and deleting sections wait for select mode, like folders (the edit lock is gone, cut list A3).
  const canEdit = user?.role !== "viewer" && selectMode;
  const { toast } = useToast();

  // Touch drag hook available for future mobile support
  // Currently disabled to ensure native HTML5 drag works on desktop
  const _touchDrag = useTouchDrag({
    item: section,
    onDragStart,
    onDragEnd,
    disabled: true, // Disabled until touch drop targets are fully implemented
  });

  const updateMutation = useMutation({
    mutationFn: async (name: string) => {
      return apiRequest("PATCH", `/api/folder-sections/${section.id}`, { name });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/folder-sections"] });
      setIsEditing(false);
    },
    onError: (error: any) => {
      toast({
        title: "Rename failed",
        description: error.message,
        variant: "destructive",
      });
    },
  });

  const deleteMutation = useMutation({
    mutationFn: async () => {
      return apiRequest("DELETE", `/api/folder-sections/${section.id}`);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/folder-sections"] });
    },
    onError: (error: any) => {
      toast({
        title: "Delete failed",
        description: error.message,
        variant: "destructive",
      });
    },
  });

  const handleSave = () => {
    if (editName.trim() && editName !== section.name) {
      updateMutation.mutate(editName.trim());
    } else {
      setIsEditing(false);
      setEditName(section.name);
    }
  };

  const handleCancel = () => {
    setIsEditing(false);
    setEditName(section.name);
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Enter") {
      handleSave();
    } else if (e.key === "Escape") {
      handleCancel();
    }
  };

  const sectionNameSlug = section.name.toLowerCase().replace(/\s+/g, "-").replace(/[^a-z0-9-]/g, "");

  return (
    <>
      <div
        className={cn(
          "col-span-full flex items-center gap-3 min-h-[44px] px-2 transition-all",
          (isDragTarget || isItemDropTarget) && "bg-primary/10 ring-2 ring-primary rounded-md"
        )}
        data-testid={`section-divider-${section.id}`}
        onDragOver={(e) => {
          e.preventDefault();
          onDragOver?.();
          onItemDragOver?.(e);
        }}
        onDragLeave={(e) => {
          onItemDragLeave?.(e);
        }}
        onDrop={(e) => {
          e.preventDefault();
          onDrop?.();
          onItemDrop?.(e);
        }}
      >
        <motion.div
          className="overflow-hidden flex-shrink-0"
          initial={false}
          animate={{ 
            width: (draggable && !hideDragHandle) ? 16 : 0,
            opacity: (draggable && !hideDragHandle) ? 1 : 0,
            marginRight: (draggable && !hideDragHandle) ? 0 : -8
          }}
          transition={{ type: "spring", stiffness: 300, damping: 28 }}
        >
          <div
            draggable
            onDragStart={(e) => {
              e.dataTransfer.effectAllowed = "move";
              onDragStart?.();
            }}
            onDragEnd={onDragEnd}
            className="cursor-grab active:cursor-grabbing text-muted-foreground hover:text-foreground"
            data-testid={`drag-handle-section-${sectionNameSlug}`}
          >
            <GripVertical className="w-4 h-4" />
          </div>
        </motion.div>

        <div className="flex-1 flex items-center gap-3">
          <div className="flex-1 h-px bg-border" />
          
          {isEditing ? (
            <div className="flex items-center gap-2">
              <Input
                value={editName}
                onChange={(e) => setEditName(e.target.value)}
                onKeyDown={handleKeyDown}
                className="h-8 w-48 text-sm font-medium"
                autoFocus
                data-testid={`input-section-name-${section.id}`}
              />
              <Button
                size="sm"
                variant="ghost"
                className="h-7 w-7 min-h-0 p-0"
                onClick={handleSave}
                disabled={updateMutation.isPending}
                data-testid={`button-save-section-${section.id}`}
              >
                <Check className="w-4 h-4" />
              </Button>
              <Button
                size="sm"
                variant="ghost"
                className="h-7 w-7 min-h-0 p-0"
                onClick={handleCancel}
                data-testid={`button-cancel-section-${section.id}`}
              >
                <X className="w-4 h-4" />
              </Button>
            </div>
          ) : (
            <span
              className={cn(
                "text-sm font-medium text-muted-foreground uppercase tracking-wider px-3",
                canEdit && "cursor-pointer hover:text-foreground"
              )}
              onClick={() => {
                if (canEdit) {
                  setIsEditing(true);
                }
              }}
              data-testid={`text-section-name-${section.id}`}
            >
              {section.name}
            </span>
          )}
          
          <div className="flex-1 h-px bg-border" />
        </div>

        <motion.div
          className="overflow-hidden flex-shrink-0"
          initial={false}
          animate={{ 
            width: (canEdit && !isEditing) ? 28 : 0,
            opacity: (canEdit && !isEditing) ? 1 : 0
          }}
          transition={{ type: "spring", stiffness: 300, damping: 28 }}
        >
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                size="sm"
                variant="ghost"
                className="h-7 w-7 min-h-0 p-0"
                data-testid={`button-section-menu-${section.id}`}
              >
                <MoreVertical className="w-4 h-4" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem
                onClick={() => setIsEditing(true)}
                data-testid={`menu-item-rename-section-${section.id}`}
              >
                <Pencil className="w-4 h-4 mr-2" />
                Rename
              </DropdownMenuItem>
              <DropdownMenuItem
                onClick={() => setDeleteOpen(true)}
                className="text-destructive"
                data-testid={`menu-item-delete-section-${section.id}`}
              >
                <Trash2 className="w-4 h-4 mr-2" />
                Delete
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </motion.div>
      </div>

      <AlertDialog open={deleteOpen} onOpenChange={setDeleteOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete Section</AlertDialogTitle>
            <AlertDialogDescription>
              Are you sure you want to delete the section "{section.name}"? This will only remove the divider header, not the items below it.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel data-testid={`button-cancel-delete-section-${section.id}`}>
              Cancel
            </AlertDialogCancel>
            <AlertDialogAction
              onClick={() => deleteMutation.mutate()}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              data-testid={`button-confirm-delete-section-${section.id}`}
            >
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
