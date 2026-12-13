import { useState, useEffect, useRef, useCallback } from "react";
import { Link, useLocation } from "wouter";
import { useAddItem } from "@/pages/inventory-app/lib/add-item-context";
import { useQuery, useMutation } from "@tanstack/react-query";
import { ItemRow } from "@/pages/inventory-app/components/inventory/item-row";
import { GroupedItemRow } from "@/pages/inventory-app/components/inventory/grouped-item-row";
import { ReservedItemRow } from "@/pages/inventory-app/components/inventory/reserved-item-row";
import { SectionDivider } from "@/pages/inventory-app/components/inventory/section-divider";
import { AddFolderModal, getFolderIcon, folderIcons } from "@/pages/inventory-app/components/inventory/add-folder-modal";
import { EditItemModal } from "@/pages/inventory-app/components/inventory/edit-item-modal";
import { EditFolderModal } from "@/pages/inventory-app/components/inventory/edit-folder-modal";
import { AddGroupModal } from "@/pages/inventory-app/components/inventory/add-group-modal";
import { EditLocationModal } from "@/pages/inventory-app/components/inventory/edit-location-modal";
import { Popover, PopoverContent, PopoverTrigger } from "@/pages/inventory-app/components/ui/popover";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/pages/inventory-app/components/ui/dropdown-menu";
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
import { Button } from "@/pages/inventory-app/components/ui/button";
import { useSwipeBack } from "@/pages/inventory-app/hooks/use-swipe-back";
import { Card, CardContent } from "@/pages/inventory-app/components/ui/card";
import { Skeleton } from "@/pages/inventory-app/components/ui/skeleton";
import { Badge } from "@/pages/inventory-app/components/ui/badge";
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from "@/pages/inventory-app/components/ui/breadcrumb";
import {
  Folder,
  Plus,
  ChevronRight,
  ChevronDown,
  Package,
  ArrowLeft,
  FolderOpen,
  FolderInput,
  FolderPlus,
  CheckSquare,
  X,
  Edit,
  Trash2,
  Filter,
  ArrowDownAZ,
  ArrowDownWideNarrow,
  GripVertical,
  FileUp,
  LayoutGrid,
  Minus,
  ArrowRight,
  MoreHorizontal,
  Search,
} from "lucide-react";
import { BatchEditModal } from "@/pages/inventory-app/components/inventory/batch-edit-modal";
import { CSVImportModal } from "@/pages/inventory-app/components/inventory/csv-import-modal";
import { MoveItemsModal } from "@/pages/inventory-app/components/inventory/move-items-modal";
import { useLock, useEditMode } from "@/pages/inventory-app/lib/edit-mode";
import { useEditModalReporter } from "@/pages/inventory-app/lib/edit-modal-context";
import { useLongPress } from "@/pages/inventory-app/hooks/use-long-press";
import { useAuth } from "@/pages/inventory-app/lib/auth";
import { useDragDrop } from "@/pages/inventory-app/lib/drag-drop";
import { queryClient, apiRequest } from "@/pages/inventory-app/lib/queryClient";
import { useToast } from "@/pages/inventory-app/hooks/use-toast";
import { cn } from "@/pages/inventory-app/lib/utils";
import { useSelection } from "@/pages/inventory-app/lib/selection-context";
import { useAddAction } from "@/pages/inventory-app/lib/add-action-context";
import type { Folder as FolderType, Item, Location as LocationType, FolderGroup, FolderSection } from "@shared/schema/inventory";
import type { ItemWithReservation } from "@shared/inventory/reserved-items";

export default function LocationPage() {
  const [pathname, navigate] = useLocation();
  const { isLocked, resetTimer } = useLock();
  const { enableEditMode } = useEditMode();
  const { user } = useAuth();
  const canEdit = user?.role !== "viewer";
  const { draggedItem, setDraggedItem, isDragging } = useDragDrop();
  const setEditModalOpen = useEditModalReporter();
  const { toast } = useToast();
  
  const longPressHandlers = useLongPress({
    threshold: 600,
    onLongPress: () => {
      if (canEdit && isLocked) {
        enableEditMode();
      }
    },
  });
  const { openAddItem, closeAddItem } = useAddItem();
  const [addFolderOpen, setAddFolderOpen] = useState(false);
  const [editItemOpen, setEditItemOpen] = useState(false);
  const [editingItem, setEditingItem] = useState<Item | null>(null);
  const [dropTargetId, setDropTargetId] = useState<string | null>(null);
  const { selectedIds, toggleSelection, clearSelection } = useSelection();
  
  // Selection mode is active when edit mode is active (unlocked)
  const selectMode = !isLocked;
  const [batchEditOpen, setBatchEditOpen] = useState(false);
  const [selectedTags, setSelectedTags] = useState<Set<string>>(new Set());
  const [sortAlphabetically, setSortAlphabeticallyState] = useState(false);
  const [folderSearch, setFolderSearch] = useState("");
  const [dragSourceItem, setDragSourceItem] = useState<Item | null>(null);
  const [dragTargetItem, setDragTargetItem] = useState<Item | null>(null);
  const [dragSourceFolder, setDragSourceFolder] = useState<FolderType | null>(null);
  const [dragTargetFolder, setDragTargetFolder] = useState<FolderType | null>(null);
  const [dragSourceGroup, setDragSourceGroup] = useState<{ groupId: string; groupName: string } | null>(null);
  const [dragTargetGroup, setDragTargetGroup] = useState<{ groupId: string; groupName: string } | null>(null);
  const [editFolderOpen, setEditFolderOpen] = useState(false);
  const [editingFolder, setEditingFolder] = useState<FolderType | null>(null);
  const [addGroupOpen, setAddGroupOpen] = useState(false);
  const [dropTargetGroup, setDropTargetGroup] = useState<string | null>(null);
  const [addSectionOpen, setAddSectionOpen] = useState(false);
  const [newSectionName, setNewSectionName] = useState("");
  const [dragSourceSection, setDragSourceSection] = useState<FolderSection | null>(null);
  const [dragTargetSection, setDragTargetSection] = useState<FolderSection | null>(null);
  const [itemDropTargetSection, setItemDropTargetSection] = useState<FolderSection | null>(null);
  const [editLocationOpen, setEditLocationOpen] = useState(false);
  const [deleteLocationOpen, setDeleteLocationOpen] = useState(false);
  const [csvImportOpen, setCsvImportOpen] = useState(false);
  const [deleteItemsDialogOpen, setDeleteItemsDialogOpen] = useState(false);
  const [moveItemsOpen, setMoveItemsOpen] = useState(false);
  
  // Item highlight state from URL param
  const [highlightItemId, setHighlightItemId] = useState<string | null>(null);
  
  // Function to check and process highlight param from URL
  const processHighlightParam = () => {
    const searchParams = new URLSearchParams(window.location.search);
    const highlight = searchParams.get('highlight');
    if (highlight) {
      setHighlightItemId(highlight);
      // Remove the param from URL after reading (keep URL clean)
      window.history.replaceState({}, '', window.location.pathname);
    }
  };
  
  // Check on initial mount
  useEffect(() => {
    processHighlightParam();
  }, []);
  
  // Listen for navigation events (popstate for back/forward, custom event for wouter navigate)
  useEffect(() => {
    const handleNavigation = () => {
      // Small delay to ensure URL is updated
      setTimeout(processHighlightParam, 0);
    };
    
    window.addEventListener('popstate', handleNavigation);
    // Wouter uses pushState internally, listen for our custom trigger
    window.addEventListener('highlightCheck', handleNavigation);
    
    return () => {
      window.removeEventListener('popstate', handleNavigation);
      window.removeEventListener('highlightCheck', handleNavigation);
    };
  }, []);
  
  // Also re-check when pathname changes (catches wouter navigation)
  useEffect(() => {
    processHighlightParam();
  }, [pathname]);
  
  // Auto-clear highlight after showing
  useEffect(() => {
    if (highlightItemId) {
      const timer = setTimeout(() => setHighlightItemId(null), 5000);
      return () => clearTimeout(timer);
    }
  }, [highlightItemId]);
  
  const { registerAddAction, unregisterAddAction } = useAddAction();
  
  // Inline editing state
  const [editingLocationName, setEditingLocationName] = useState(false);
  const [editingFolderName, setEditingFolderName] = useState(false);
  const [inlineLocationName, setInlineLocationName] = useState("");
  const [inlineFolderName, setInlineFolderName] = useState("");
  const [locationIconPickerOpen, setLocationIconPickerOpen] = useState(false);
  const [folderIconPickerOpen, setFolderIconPickerOpen] = useState(false);
  const locationNameInputRef = useRef<HTMLInputElement>(null);
  const folderNameInputRef = useRef<HTMLInputElement>(null);
  
  // Inline editing for folder cards
  const [editingFolderCardId, setEditingFolderCardId] = useState<string | null>(null);
  const [inlineFolderCardName, setInlineFolderCardName] = useState("");
  const [folderCardIconPickerOpenId, setFolderCardIconPickerOpenId] = useState<string | null>(null);

  // Parse locationId and folderId directly from URL path to ensure reactivity
  const pathParts = pathname.split('/').filter(Boolean);
  const locationId = pathParts[1] || '';
  const folderId = pathParts.length > 2 ? pathParts[2] : undefined;

  // Wrapper to persist sort preference to localStorage
  const setSortAlphabetically = (value: boolean) => {
    setSortAlphabeticallyState(value);
    if (folderId) {
      localStorage.setItem(`folder-sort-${folderId}`, value ? 'alpha' : 'manual');
    }
  };

  // Load sort preference from localStorage when folder changes
  useEffect(() => {
    if (folderId) {
      const saved = localStorage.getItem(`folder-sort-${folderId}`);
      setSortAlphabeticallyState(saved === 'alpha');
    } else {
      setSortAlphabeticallyState(false);
    }
  }, [folderId]);

  // Reset component state when folderId or locationId changes (fixes back button navigation)
  useEffect(() => {
    clearSelection();
    setSelectedTags(new Set());
    closeAddItem();
    setAddFolderOpen(false);
    setEditItemOpen(false);
    setEditingItem(null);
    setDropTargetId(null);
    setDragSourceItem(null);
    setDragTargetItem(null);
    setDragSourceFolder(null);
    setDragTargetFolder(null);
    setDragSourceGroup(null);
    setDragTargetGroup(null);
    setEditFolderOpen(false);
    setEditingFolder(null);
  }, [folderId, locationId]);

  // Clear selection when locking
  useEffect(() => {
    if (isLocked) {
      clearSelection();
    }
  }, [isLocked]);

  useSwipeBack({
    enabled: !!folderId,
    onBack: () => {
      const backPath = currentFolder?.parentFolderId 
        ? `/location/${locationId}/${currentFolder.parentFolderId}` 
        : `/location/${locationId}`;
      navigate(backPath);
    },
  });

  const invalidatePageData = useCallback(() => {
    queryClient.invalidateQueries({
      predicate: (q) => typeof q.queryKey[0] === 'string' && (q.queryKey[0] as string).endsWith('/page-data')
    });
  }, []);

  const moveItemMutation = useMutation({
    mutationFn: async ({ itemId, targetFolderId }: { itemId: string; targetFolderId: string }) => {
      return apiRequest("PATCH", `/api/items/${itemId}`, { folderId: targetFolderId });
    },
    onSuccess: () => {
      invalidatePageData();
      queryClient.invalidateQueries({ queryKey: ["/api/items"] });
      queryClient.invalidateQueries({ queryKey: ["/api/stats"] });
      resetTimer();
    },
    onError: (error: any) => {
      toast({
        title: "Move failed",
        description: error.message,
        variant: "destructive",
      });
    },
  });

  const deleteFolderMutation = useMutation({
    mutationFn: async (folderId: string) => {
      return apiRequest("DELETE", `/api/folders/${folderId}`);
    },
    onSuccess: () => {
      invalidatePageData();
      queryClient.invalidateQueries({ 
        predicate: (query) => {
          const key = query.queryKey[0];
          return typeof key === "string" && key.startsWith("/api/folders");
        }
      });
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

  const createSectionMutation = useMutation({
    mutationFn: async ({ folderId, name }: { folderId: string; name: string }) => {
      return apiRequest("POST", "/api/folder-sections", { folderId, name, sortOrder: 0 });
    },
    onSuccess: () => {
      invalidatePageData();
      queryClient.invalidateQueries({ queryKey: ["/api/folder-sections"] });
      resetTimer();
      setAddSectionOpen(false);
      setNewSectionName("");
    },
    onError: (error: any) => {
      toast({
        title: "Create failed",
        description: error.message,
        variant: "destructive",
      });
    },
  });

  const deleteLocationMutation = useMutation({
    mutationFn: async (locId: string) => {
      return apiRequest("DELETE", `/api/locations/${locId}`);
    },
    onSuccess: () => {
      invalidatePageData();
      queryClient.invalidateQueries({ queryKey: ["/api/locations"] });
      queryClient.invalidateQueries({ queryKey: [`/api/locations/${locationId}`] });
      queryClient.invalidateQueries({ queryKey: ["/api/stats"] });
      resetTimer();
      navigate("/");
    },
    onError: (error: any) => {
      toast({
        title: "Delete failed",
        description: error.message,
        variant: "destructive",
      });
    },
  });

  const deleteItemsMutation = useMutation({
    mutationFn: async (itemIds: string[]) => {
      await Promise.all(itemIds.map(id => apiRequest("DELETE", `/api/items/${id}`)));
    },
    onSuccess: () => {
      invalidatePageData();
      queryClient.invalidateQueries({ queryKey: ["/api/items"] });
      queryClient.invalidateQueries({ queryKey: ["/api/stats"] });
      resetTimer();
      clearSelection();
    },
    onError: (error: any) => {
      toast({
        title: "Delete failed",
        description: error.message,
        variant: "destructive",
      });
    },
  });

  const updateLocationInlineMutation = useMutation({
    mutationFn: async (data: { name?: string; type?: string; iconColor?: string | null }) => {
      if (!location?.id) throw new Error("Location not loaded");
      return apiRequest("PATCH", `/api/locations/${location.id}`, data);
    },
    onSuccess: () => {
      invalidatePageData();
      queryClient.invalidateQueries({ queryKey: ["/api/locations"] });
      queryClient.invalidateQueries({ queryKey: [`/api/locations/${locationId}`] });
      queryClient.invalidateQueries({ queryKey: ["/api/stats"] });
      resetTimer();
    },
    onError: (error: any) => {
      toast({
        title: "Update failed",
        description: error.message,
        variant: "destructive",
      });
    },
  });

  const updateFolderInlineMutation = useMutation({
    mutationFn: async (data: { name?: string; icon?: string; iconColor?: string | null }) => {
      if (!resolvedFolderId) return;
      return apiRequest("PATCH", `/api/folders/${resolvedFolderId}`, data);
    },
    onSuccess: () => {
      invalidatePageData();
      queryClient.invalidateQueries({ queryKey: ["/api/folders"] });
      queryClient.invalidateQueries({ queryKey: [`/api/locations/${locationId}`] });
      resetTimer();
    },
    onError: (error: any) => {
      toast({
        title: "Update failed",
        description: error.message,
        variant: "destructive",
      });
    },
  });

  const updateFolderCardMutation = useMutation({
    mutationFn: async ({ folderId: targetFolderId, data }: { folderId: string; data: { name?: string; icon?: string; iconColor?: string | null } }) => {
      return apiRequest("PATCH", `/api/folders/${targetFolderId}`, data);
    },
    onSuccess: () => {
      invalidatePageData();
      queryClient.invalidateQueries({ queryKey: ["/api/folders"] });
      queryClient.invalidateQueries({ queryKey: [`/api/locations/${locationId}`] });
      resetTimer();
      setEditingFolderCardId(null);
      setFolderCardIconPickerOpenId(null);
    },
    onError: (error: any) => {
      toast({
        title: "Update failed",
        description: error.message,
        variant: "destructive",
      });
    },
  });

  const reorderItemsMutation = useMutation({
    mutationFn: async (itemIds: string[]) => {
      return apiRequest("POST", "/api/items/reorder", { itemIds });
    },
    onSuccess: () => {
      invalidatePageData();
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

  const reorderFoldersMutation = useMutation({
    mutationFn: async (folderIds: string[]) => {
      return apiRequest("POST", "/api/folders/reorder", { folderIds });
    },
    onSuccess: () => {
      invalidatePageData();
      queryClient.invalidateQueries({ queryKey: ["/api/folders"], exact: false });
      queryClient.invalidateQueries({ queryKey: ["/api/locations", locationId] });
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

  const reorderGroupsMutation = useMutation({
    mutationFn: async (groupIds: string[]) => {
      return apiRequest("POST", "/api/folder-groups/reorder", { groupIds });
    },
    onSuccess: () => {
      invalidatePageData();
      queryClient.invalidateQueries({ queryKey: ["/api/folder-groups"] });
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

  const reorderFolderContentsMutation = useMutation({
    mutationFn: async ({ folderId, orderedList }: { folderId: string; orderedList: Array<{ type: 'section' | 'group' | 'item'; id: string }> }) => {
      return apiRequest("POST", `/api/folders/${folderId}/reorder-contents`, { orderedList });
    },
    onSuccess: () => {
      invalidatePageData();
      queryClient.invalidateQueries({ queryKey: ["/api/folder-sections"] });
      queryClient.invalidateQueries({ queryKey: ["/api/folder-groups"] });
      queryClient.invalidateQueries({ queryKey: ["/api/items"] });
      resetTimer();
    },
    onError: (error: any) => {
      toast({
        title: "Move failed",
        description: error.message,
        variant: "destructive",
      });
    },
  });

  const changeItemGroupMutation = useMutation({
    mutationFn: async ({ itemId, groupName }: { itemId: string; groupName: string | null }) => {
      return apiRequest("PATCH", `/api/items/${itemId}`, { groupName });
    },
    onSuccess: () => {
      invalidatePageData();
      queryClient.invalidateQueries({ queryKey: ["/api/items"] });
      resetTimer();
    },
    onError: (error: any) => {
      toast({
        title: "Move failed",
        description: error.message,
        variant: "destructive",
      });
    },
  });

  const handleDuplicateItem = async (sourceItem: Item) => {
    if (!resolvedFolderId) return;
    
    // Create duplicate without sortOrder
    const duplicateData = {
      folderId: sourceItem.folderId,
      name: sourceItem.name,
      category: sourceItem.category,
      quantity: sourceItem.quantity,
      wireLengthFt: sourceItem.wireLengthFt,
      wireNotes: sourceItem.wireNotes,
      consumableStatus: sourceItem.consumableStatus,
      condition: sourceItem.condition,
      cost: sourceItem.cost,
      salePrice: sourceItem.salePrice,
      tags: sourceItem.tags,
      groupName: sourceItem.groupName,
      variantLabel: sourceItem.variantLabel,
    };
    
    const response = await apiRequest("POST", "/api/items", duplicateData);
    const newItem = await response.json();
    
    // Build the unified list and insert new item after the original
    const allEntries: Array<{ type: 'section' | 'group' | 'item'; id: string; sortOrder: number }> = [];
    
    folderSections?.forEach(s => {
      allEntries.push({ type: 'section', id: s.id, sortOrder: s.sortOrder });
    });
    
    folderGroups?.forEach(g => {
      allEntries.push({ type: 'group', id: g.id, sortOrder: g.sortOrder ?? 0 });
    });
    
    // Add all ungrouped items including the new one
    items?.filter(i => !i.groupName).forEach(i => {
      allEntries.push({ type: 'item', id: i.id, sortOrder: i.sortOrder ?? 0 });
    });
    // Add the new item at the end (will be repositioned)
    allEntries.push({ type: 'item', id: newItem.id, sortOrder: 999999 });
    
    // Sort by current sortOrder
    allEntries.sort((a, b) => a.sortOrder - b.sortOrder);
    
    // Find the original item and insert the new one right after it
    const originalIndex = allEntries.findIndex(e => e.type === 'item' && e.id === sourceItem.id);
    const newIndex = allEntries.findIndex(e => e.type === 'item' && e.id === newItem.id);
    
    if (originalIndex !== -1 && newIndex !== -1) {
      // Remove new item from end
      const [newEntry] = allEntries.splice(newIndex, 1);
      // Insert after original (account for splice)
      const insertPos = newIndex < originalIndex ? originalIndex : originalIndex + 1;
      allEntries.splice(insertPos, 0, newEntry);
    }
    
    const orderedList = allEntries.map(e => ({ type: e.type, id: e.id }));
    await apiRequest("POST", `/api/folders/${resolvedFolderId}/reorder-contents`, { orderedList });
    
    // Invalidate queries to refresh data
    invalidatePageData();
    queryClient.invalidateQueries({ queryKey: ["/api/items"] });
    queryClient.invalidateQueries({ queryKey: ["/api/folder-sections"] });
    queryClient.invalidateQueries({ queryKey: ["/api/folder-groups"] });
    queryClient.invalidateQueries({ queryKey: ["/api/stats"] });
  };

  const handleFolderDragStart = (folder: FolderType) => {
    setDragSourceFolder(folder);
  };

  const handleFolderDragEnd = () => {
    setDragSourceFolder(null);
    setDragTargetFolder(null);
  };

  const handleFolderDragOver = (folder: FolderType) => {
    if (dragSourceFolder && dragSourceFolder.id !== folder.id) {
      setDragTargetFolder(folder);
    }
  };

  const handleFolderDrop = (targetFolder: FolderType) => {
    if (!dragSourceFolder || dragSourceFolder.id === targetFolder.id || !folders) return;
    
    const sortedFolders = [...folders].sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0));
    const sourceIndex = sortedFolders.findIndex(f => f.id === dragSourceFolder.id);
    const targetIndex = sortedFolders.findIndex(f => f.id === targetFolder.id);
    
    if (sourceIndex === -1 || targetIndex === -1) return;
    
    const newOrder = [...sortedFolders];
    const [removed] = newOrder.splice(sourceIndex, 1);
    newOrder.splice(targetIndex, 0, removed);
    
    const newFolderIds = newOrder.map(f => f.id);
    reorderFoldersMutation.mutate(newFolderIds);
    
    setDragSourceFolder(null);
    setDragTargetFolder(null);
  };

  const handleItemDragStart = (item: Item) => {
    setDragSourceItem(item);
  };

  const handleItemDragEnd = () => {
    setDragSourceItem(null);
    setDragTargetItem(null);
  };

  const handleItemDragOver = (item: Item) => {
    if (dragSourceItem && dragSourceItem.id !== item.id) {
      setDragTargetItem(item);
    }
  };

  const handleItemDrop = (targetItem: Item) => {
    if (!dragSourceItem || dragSourceItem.id === targetItem.id || !folderId) return;
    if (selectedTags.size > 0 || sortAlphabetically) return;
    
    // Use the unified list reordering for consistency
    const allEntries: Array<{ type: 'section' | 'group' | 'item'; id: string; sortOrder: number }> = [];
    
    // Add sections
    folderSections?.forEach(s => {
      allEntries.push({ type: 'section', id: s.id, sortOrder: s.sortOrder });
    });
    
    // Add groups
    folderGroups?.forEach(g => {
      allEntries.push({ type: 'group', id: g.id, sortOrder: g.sortOrder ?? 0 });
    });
    
    // Add ungrouped items only (items with groupName are handled separately within groups)
    items?.filter(i => !i.groupName).forEach(i => {
      allEntries.push({ type: 'item', id: i.id, sortOrder: i.sortOrder ?? 0 });
    });
    
    // Sort by current sortOrder
    allEntries.sort((a, b) => a.sortOrder - b.sortOrder);
    
    // Find source and target positions
    const sourceIndex = allEntries.findIndex(e => e.type === 'item' && e.id === dragSourceItem.id);
    const targetIndex = allEntries.findIndex(e => e.type === 'item' && e.id === targetItem.id);
    
    if (sourceIndex === -1 || targetIndex === -1) return;
    
    // Move the item
    const [removed] = allEntries.splice(sourceIndex, 1);
    allEntries.splice(targetIndex, 0, removed);
    
    const orderedList = allEntries.map(e => ({ type: e.type, id: e.id }));
    reorderFolderContentsMutation.mutate({ folderId: resolvedFolderId!, orderedList });
    
    setDragSourceItem(null);
    setDragTargetItem(null);
  };

  const handleGroupDragOver = (e: React.DragEvent, groupName: string) => {
    e.preventDefault();
    e.stopPropagation();
    if (draggedItem && draggedItem.groupName !== groupName) {
      e.dataTransfer.dropEffect = "move";
      setDropTargetGroup(groupName);
    }
  };

  const handleGroupDragLeave = (e: React.DragEvent) => {
    e.preventDefault();
    setDropTargetGroup(null);
  };

  const handleGroupDrop = (e: React.DragEvent, groupName: string) => {
    e.preventDefault();
    e.stopPropagation();
    setDropTargetGroup(null);
    
    if (draggedItem && draggedItem.groupName !== groupName) {
      changeItemGroupMutation.mutate({ 
        itemId: draggedItem.id, 
        groupName 
      });
    }
    setDraggedItem(null);
  };

  // Touch drag handlers for mobile support
  const handleTouchDragOver = (targetId: string, targetType: string) => {
    if (targetType === 'item' && dragSourceItem) {
      const targetItem = items?.find(i => i.id === targetId);
      if (targetItem && targetItem.id !== dragSourceItem.id) {
        setDragTargetItem(targetItem);
      }
    } else if (targetType === 'group' && draggedItem) {
      setDropTargetGroup(targetId);
    }
  };

  const handleTouchDrop = (targetId: string, targetType: string) => {
    if (targetType === 'item' && dragSourceItem && folderId) {
      const targetItem = items?.find(i => i.id === targetId);
      if (targetItem) {
        handleItemDrop(targetItem);
      }
    } else if (targetType === 'group' && draggedItem) {
      changeItemGroupMutation.mutate({ 
        itemId: draggedItem.id, 
        groupName: targetId 
      });
      setDraggedItem(null);
      setDropTargetGroup(null);
    } else if (targetType === 'ungrouped' && draggedItem?.groupName) {
      changeItemGroupMutation.mutate({ 
        itemId: draggedItem.id, 
        groupName: null 
      });
      setDraggedItem(null);
      setDropTargetGroup(null);
    }
    // Defensive cleanup: always clear drag state on drop
    setDragSourceItem(null);
    setDragTargetItem(null);
  };

  // Group reordering handlers
  const handleGroupReorderDragStart = (groupId: string, groupName: string) => {
    setDragSourceGroup({ groupId, groupName });
  };

  const handleGroupReorderDragEnd = () => {
    setDragSourceGroup(null);
    setDragTargetGroup(null);
  };

  const handleGroupReorderDragOver = (groupId: string, groupName: string) => {
    if (dragSourceGroup && dragSourceGroup.groupId !== groupId) {
      setDragTargetGroup({ groupId, groupName });
    }
  };

  const handleGroupReorderDrop = (targetGroupId: string) => {
    if (!dragSourceGroup || dragSourceGroup.groupId === targetGroupId || !folderGroups) return;
    
    const sortedGroups = [...folderGroups].sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0));
    const sourceIndex = sortedGroups.findIndex(g => g.id === dragSourceGroup.groupId);
    const targetIndex = sortedGroups.findIndex(g => g.id === targetGroupId);
    
    if (sourceIndex === -1 || targetIndex === -1) return;
    
    const newOrder = [...sortedGroups];
    const [removed] = newOrder.splice(sourceIndex, 1);
    newOrder.splice(targetIndex, 0, removed);
    
    const newGroupIds = newOrder.map(g => g.id);
    reorderGroupsMutation.mutate(newGroupIds);
    
    setDragSourceGroup(null);
    setDragTargetGroup(null);
  };

  // Section reordering handlers
  const handleSectionDragStart = (section: FolderSection) => {
    setDragSourceSection(section);
  };

  const handleSectionDragEnd = () => {
    setDragSourceSection(null);
    setDragTargetSection(null);
  };

  const handleSectionDragOver = (section: FolderSection) => {
    if (dragSourceSection && dragSourceSection.id !== section.id) {
      setDragTargetSection(section);
    }
  };

  const handleSectionDrop = (targetSection: FolderSection) => {
    if (!dragSourceSection || dragSourceSection.id === targetSection.id || !folderId) return;
    
    // Build the unified list for reordering
    const allEntries: Array<{ type: 'section' | 'group' | 'item'; id: string; sortOrder: number }> = [];
    
    // Add sections
    folderSections?.forEach(s => {
      allEntries.push({ type: 'section', id: s.id, sortOrder: s.sortOrder });
    });
    
    // Add groups
    folderGroups?.forEach(g => {
      allEntries.push({ type: 'group', id: g.id, sortOrder: g.sortOrder ?? 0 });
    });
    
    // Add ungrouped items
    items?.filter(i => !i.groupName).forEach(i => {
      allEntries.push({ type: 'item', id: i.id, sortOrder: i.sortOrder ?? 0 });
    });
    
    // Sort by current sortOrder
    allEntries.sort((a, b) => a.sortOrder - b.sortOrder);
    
    // Find and move the dragged section
    const sourceIndex = allEntries.findIndex(e => e.type === 'section' && e.id === dragSourceSection.id);
    const targetIndex = allEntries.findIndex(e => e.type === 'section' && e.id === targetSection.id);
    
    if (sourceIndex === -1 || targetIndex === -1) return;
    
    const [removed] = allEntries.splice(sourceIndex, 1);
    allEntries.splice(targetIndex, 0, removed);
    
    const orderedList = allEntries.map(e => ({ type: e.type, id: e.id }));
    reorderFolderContentsMutation.mutate({ folderId: resolvedFolderId!, orderedList });
    
    setDragSourceSection(null);
    setDragTargetSection(null);
  };

  const handleItemDropOnSection = (targetSection: FolderSection) => {
    if (!resolvedFolderId) return;
    
    // Get the item or group being dragged
    const draggedItemData = dragSourceItem || draggedItem;
    const draggedGroupData = dragSourceGroup;
    
    if (!draggedItemData && !draggedGroupData) return;
    
    // Build the unified list for reordering
    const allEntries: Array<{ type: 'section' | 'group' | 'item'; id: string; sortOrder: number }> = [];
    
    // Add sections
    folderSections?.forEach(s => {
      allEntries.push({ type: 'section', id: s.id, sortOrder: s.sortOrder });
    });
    
    // Add groups
    folderGroups?.forEach(g => {
      allEntries.push({ type: 'group', id: g.id, sortOrder: g.sortOrder ?? 0 });
    });
    
    // Add ungrouped items
    items?.filter(i => !i.groupName).forEach(i => {
      allEntries.push({ type: 'item', id: i.id, sortOrder: i.sortOrder ?? 0 });
    });
    
    // Sort by current sortOrder
    allEntries.sort((a, b) => a.sortOrder - b.sortOrder);
    
    // Find the target section's position
    const targetIndex = allEntries.findIndex(e => e.type === 'section' && e.id === targetSection.id);
    if (targetIndex === -1) return;
    
    if (draggedItemData) {
      // Remove the item from its current position and place it after the section
      const sourceIndex = allEntries.findIndex(e => e.type === 'item' && e.id === draggedItemData.id);
      if (sourceIndex !== -1) {
        const [removed] = allEntries.splice(sourceIndex, 1);
        // Insert after the section
        const insertIndex = sourceIndex < targetIndex ? targetIndex : targetIndex + 1;
        allEntries.splice(insertIndex, 0, removed);
      }
    } else if (draggedGroupData) {
      // Remove the group from its current position and place it after the section
      const sourceIndex = allEntries.findIndex(e => e.type === 'group' && e.id === draggedGroupData.groupId);
      if (sourceIndex !== -1) {
        const [removed] = allEntries.splice(sourceIndex, 1);
        // Insert after the section
        const insertIndex = sourceIndex < targetIndex ? targetIndex : targetIndex + 1;
        allEntries.splice(insertIndex, 0, removed);
      }
    }
    
    const orderedList = allEntries.map(e => ({ type: e.type, id: e.id }));
    reorderFolderContentsMutation.mutate({ folderId: resolvedFolderId!, orderedList });
    
    // Clean up drag state
    setDragSourceItem(null);
    setDraggedItem(null);
    setDragSourceGroup(null);
    setItemDropTargetSection(null);
  };

  const handleDeleteFolder = (e: React.MouseEvent, folder: FolderType) => {
    e.stopPropagation();
    if (confirm(`Delete folder "${folder.name}"? This cannot be undone.`)) {
      deleteFolderMutation.mutate(folder.id);
    }
  };

  const handleDragOver = (e: React.DragEvent, targetFolder: FolderType) => {
    e.preventDefault();
    e.stopPropagation();
    if (draggedItem && draggedItem.folderId !== targetFolder.id) {
      e.dataTransfer.dropEffect = "move";
      setDropTargetId(targetFolder.id);
    }
  };

  const handleDragLeave = (e: React.DragEvent) => {
    e.preventDefault();
    setDropTargetId(null);
  };

  const handleDrop = (e: React.DragEvent, targetFolder: FolderType) => {
    e.preventDefault();
    e.stopPropagation();
    setDropTargetId(null);
    
    if (draggedItem && draggedItem.folderId !== targetFolder.id) {
      moveItemMutation.mutate({ 
        itemId: draggedItem.id, 
        targetFolderId: targetFolder.id 
      });
    }
    setDraggedItem(null);
  };

  const pageDataKey = [`/api/locations/${locationId}/page-data`, folderId ? { folderId } : {}] as const;

  const { data: pageData, isLoading } = useQuery<{
    location: LocationType;
    currentFolder: FolderType | null;
    folders: FolderType[];
    items: Item[];
    folderGroups: FolderGroup[];
    folderSections: FolderSection[];
    breadcrumbs: { id: string; name: string; slug: string | null; type: string }[];
    reservedItems?: Array<ItemWithReservation & { originFolderId: string | null }>;
    folderAvailability?: Record<string, { availableQuantity: number; reservedQuantity: number }>;
  }>({
    queryKey: pageDataKey,
    enabled: !!locationId,
  });

  const location = pageData?.location;
  const currentFolder = pageData?.currentFolder ?? undefined;
  const resolvedFolderId = currentFolder?.id;
  const folders = pageData?.folders;
  const items = pageData?.items;
  const breadcrumbs = pageData?.breadcrumbs;
  const folderGroups = pageData?.folderGroups;
  const folderSections = pageData?.folderSections;
  const reservedItems = pageData?.reservedItems ?? [];
  const folderAvailability = pageData?.folderAvailability ?? {};
  const Icon = getFolderIcon(location?.type);
  const isProjectsLocation = location?.name === "Projects";

  useEffect(() => {
    registerAddAction({
      onAdd: () => openAddItem({
        locationId: location?.id,
        folderId: resolvedFolderId,
      }),
      label: "Add Item",
    });
    return () => unregisterAddAction();
  }, [registerAddAction, unregisterAddAction, openAddItem, location?.id, resolvedFolderId]);

  const handleItemSelectChange = (itemId: string, _selected: boolean) => {
    toggleSelection(itemId);
  };

  const selectedItems = items?.filter((item) => selectedIds.has(item.id)) || [];

  const allTags = items
    ? Array.from(new Set(items.flatMap((item) => item.tags || []))).filter(Boolean).sort()
    : [];

  const toggleTag = (tag: string) => {
    setSelectedTags((prev) => {
      const next = new Set(prev);
      if (next.has(tag)) {
        next.delete(tag);
      } else {
        next.add(tag);
      }
      return next;
    });
  };

  const clearTagFilters = () => {
    setSelectedTags(new Set());
  };

  const filteredAndSortedItems = (() => {
    if (!items) return [];
    let result = [...items];
    
    // Apply search filter
    if (folderSearch.trim()) {
      const searchLower = folderSearch.toLowerCase().trim();
      result = result.filter((item) =>
        item.name.toLowerCase().includes(searchLower) ||
        item.tags?.some((tag) => tag.toLowerCase().includes(searchLower))
      );
    }
    
    if (selectedTags.size > 0) {
      result = result.filter((item) =>
        item.tags?.some((tag) => selectedTags.has(tag))
      );
    }
    
    if (sortAlphabetically) {
      result.sort((a, b) => a.name.localeCompare(b.name));
    } else {
      result.sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0));
    }
    
    return result;
  })();

  const handleBatchComplete = () => {
    clearSelection();
  };

  const handleEditItem = (item: Item) => {
    setEditingItem(item);
    setEditItemOpen(true);
  };

  // State for single item move
  const [singleMoveItemId, setSingleMoveItemId] = useState<string | null>(null);
  
  const handleMoveItem = (item: Item) => {
    setSingleMoveItemId(item.id);
    setMoveItemsOpen(true);
  };

  // Keep the shared edit-modal flag in sync with the move modal's actual
  // visibility. The modal is only rendered when resolvedFolderId exists, so
  // include that in the condition to avoid a stale flag hiding the bottom nav
  // if the modal unmounts (e.g. navigating back to the location root).
  useEffect(() => {
    setEditModalOpen(moveItemsOpen && !!resolvedFolderId);
  }, [moveItemsOpen, resolvedFolderId, setEditModalOpen]);

  // Get the item IDs for move modal - either from selection or single item
  const moveItemIds = singleMoveItemId ? [singleMoveItemId] : Array.from(selectedIds);

  return (
    <>
      <div className="flex-1 overflow-y-auto overflow-x-hidden pb-20 lg:pb-6">
        <div className="p-4 lg:p-6 space-y-4 max-w-full">
          {/* Header */}
          <div className="flex items-start justify-between gap-4">
            <div className="space-y-1 min-w-0">
              <Button 
                variant="ghost" 
                size="sm" 
                className="mb-2 -ml-3" 
                data-testid="button-back"
                onClick={() => {
                  if (folderId) {
                    const backPath = currentFolder?.parentFolderId 
                      ? `/location/${locationId}/${currentFolder.parentFolderId}` 
                      : `/location/${locationId}`;
                    navigate(backPath);
                  } else {
                    navigate('/inventory');
                  }
                }}
              >
                <ArrowLeft className="w-4 h-4 mr-1" />
                Back
              </Button>
              <div className="flex items-center gap-3">
                {/* Icon - clickable when unlocked */}
                {folderId ? (
                  // Folder icon with popover picker
                  <Popover open={folderIconPickerOpen} onOpenChange={setFolderIconPickerOpen}>
                    <PopoverTrigger asChild>
                      <button
                        className={cn(
                          "w-10 h-10 rounded-md bg-primary/10 flex items-center justify-center flex-shrink-0 transition-all",
                          !isLocked && "cursor-pointer hover:ring-2 hover:ring-primary/50"
                        )}
                        onClick={() => !isLocked && setFolderIconPickerOpen(true)}
                        disabled={isLocked}
                        data-testid="button-folder-icon"
                      >
                        {(() => {
                          const FolderIcon = currentFolder?.icon ? getFolderIcon(currentFolder.icon) : FolderOpen;
                          return <FolderIcon className="w-5 h-5 text-primary" style={currentFolder?.iconColor ? { color: currentFolder.iconColor } : undefined} />;
                        })()}
                      </button>
                    </PopoverTrigger>
                    <PopoverContent className="w-auto p-3" align="start">
                      <div className="space-y-3">
                        <p className="text-sm font-medium">Choose Icon</p>
                        <div className="grid grid-cols-8 gap-1.5 max-h-32 overflow-y-auto">
                          {folderIcons.map((iconItem) => {
                            const IconComponent = iconItem.icon;
                            const isSelected = currentFolder?.icon === iconItem.name;
                            return (
                              <button
                                key={iconItem.name}
                                type="button"
                                onClick={() => {
                                  updateFolderInlineMutation.mutate({ icon: iconItem.name });
                                  setFolderIconPickerOpen(false);
                                }}
                                className={cn(
                                  "w-8 h-8 rounded-md flex items-center justify-center transition-colors",
                                  isSelected ? "bg-primary text-primary-foreground" : "bg-muted hover:bg-muted/80"
                                )}
                                data-testid={`inline-folder-icon-${iconItem.name}`}
                              >
                                <IconComponent className="w-4 h-4" />
                              </button>
                            );
                          })}
                        </div>
                        <div className="border-t pt-3">
                          <p className="text-sm font-medium mb-2">Color</p>
                          <div className="flex flex-wrap gap-1.5">
                            {[
                              { name: "Default", value: null },
                              { name: "Blue", value: "#3b82f6" },
                              { name: "Green", value: "#22c55e" },
                              { name: "Purple", value: "#a855f7" },
                              { name: "Orange", value: "#f97316" },
                              { name: "Red", value: "#ef4444" },
                              { name: "Teal", value: "#14b8a6" },
                              { name: "Pink", value: "#ec4899" },
                              { name: "Indigo", value: "#6366f1" },
                            ].map((colorOption) => (
                              <button
                                key={colorOption.name}
                                type="button"
                                onClick={() => {
                                  updateFolderInlineMutation.mutate({ iconColor: colorOption.value });
                                  setFolderIconPickerOpen(false);
                                }}
                                className={cn(
                                  "w-6 h-6 rounded-md border transition-all",
                                  (currentFolder?.iconColor === colorOption.value || (!currentFolder?.iconColor && !colorOption.value))
                                    ? "ring-2 ring-primary ring-offset-1"
                                    : "hover:scale-110"
                                )}
                                style={{
                                  backgroundColor: colorOption.value || "hsl(var(--muted))",
                                  borderColor: colorOption.value ? colorOption.value : "hsl(var(--border))",
                                }}
                                title={colorOption.name}
                              />
                            ))}
                          </div>
                        </div>
                      </div>
                    </PopoverContent>
                  </Popover>
                ) : (
                  // Location icon with popover picker
                  <Popover open={locationIconPickerOpen} onOpenChange={setLocationIconPickerOpen}>
                    <PopoverTrigger asChild>
                      <button
                        className={cn(
                          "w-10 h-10 rounded-md bg-primary/10 flex items-center justify-center flex-shrink-0 transition-all",
                          !isLocked && "cursor-pointer hover:ring-2 hover:ring-primary/50"
                        )}
                        onClick={() => !isLocked && setLocationIconPickerOpen(true)}
                        disabled={isLocked}
                        data-testid="button-location-icon"
                      >
                        <Icon className="w-5 h-5 text-primary" style={location?.iconColor ? { color: location.iconColor } : undefined} />
                      </button>
                    </PopoverTrigger>
                    <PopoverContent className="w-auto p-3" align="start">
                      <div className="space-y-3">
                        <p className="text-sm font-medium">Choose Icon</p>
                        <div className="grid grid-cols-8 gap-1.5 max-h-32 overflow-y-auto">
                          {folderIcons.map((iconItem) => {
                            const IconComponent = iconItem.icon;
                            const isSelected = location?.type === iconItem.name;
                            return (
                              <button
                                key={iconItem.name}
                                type="button"
                                onClick={() => {
                                  updateLocationInlineMutation.mutate({ type: iconItem.name });
                                  setLocationIconPickerOpen(false);
                                }}
                                className={cn(
                                  "w-8 h-8 rounded-md flex items-center justify-center transition-colors",
                                  isSelected ? "bg-primary text-primary-foreground" : "bg-muted hover:bg-muted/80"
                                )}
                                data-testid={`inline-location-icon-${iconItem.name}`}
                              >
                                <IconComponent className="w-4 h-4" />
                              </button>
                            );
                          })}
                        </div>
                        <div className="border-t pt-3">
                          <p className="text-sm font-medium mb-2">Color</p>
                          <div className="flex flex-wrap gap-1.5">
                            {[
                              { name: "Default", value: null },
                              { name: "Blue", value: "#3b82f6" },
                              { name: "Green", value: "#22c55e" },
                              { name: "Purple", value: "#a855f7" },
                              { name: "Orange", value: "#f97316" },
                              { name: "Red", value: "#ef4444" },
                              { name: "Teal", value: "#14b8a6" },
                              { name: "Pink", value: "#ec4899" },
                              { name: "Indigo", value: "#6366f1" },
                            ].map((colorOption) => (
                              <button
                                key={colorOption.name}
                                type="button"
                                onClick={() => {
                                  updateLocationInlineMutation.mutate({ iconColor: colorOption.value });
                                  setLocationIconPickerOpen(false);
                                }}
                                className={cn(
                                  "w-6 h-6 rounded-md border transition-all",
                                  (location?.iconColor === colorOption.value || (!location?.iconColor && !colorOption.value))
                                    ? "ring-2 ring-primary ring-offset-1"
                                    : "hover:scale-110"
                                )}
                                style={{
                                  backgroundColor: colorOption.value || "hsl(var(--muted))",
                                  borderColor: colorOption.value ? colorOption.value : "hsl(var(--border))",
                                }}
                                title={colorOption.name}
                              />
                            ))}
                          </div>
                        </div>
                      </div>
                    </PopoverContent>
                  </Popover>
                )}
                
                {/* Name - clickable when unlocked */}
                <div className="min-w-0">
                  {folderId ? (
                    // Folder name - inline editable
                    editingFolderName ? (
                      <Input
                        ref={folderNameInputRef}
                        value={inlineFolderName}
                        onChange={(e) => setInlineFolderName(e.target.value)}
                        onBlur={() => {
                          if (inlineFolderName.trim() && inlineFolderName !== currentFolder?.name) {
                            updateFolderInlineMutation.mutate({ name: inlineFolderName.trim() });
                          }
                          setEditingFolderName(false);
                        }}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") {
                            if (inlineFolderName.trim() && inlineFolderName !== currentFolder?.name) {
                              updateFolderInlineMutation.mutate({ name: inlineFolderName.trim() });
                            }
                            setEditingFolderName(false);
                          } else if (e.key === "Escape") {
                            setEditingFolderName(false);
                          }
                        }}
                        className="text-xl font-semibold h-auto py-1 px-2 -ml-2"
                        autoFocus
                        data-testid="input-inline-folder-name"
                      />
                    ) : (
                      <h1 
                        className={cn(
                          "text-xl font-semibold truncate",
                          !isLocked && "cursor-pointer hover:bg-muted/50 rounded px-2 py-1 -ml-2 transition-colors"
                        )}
                        onClick={() => {
                          if (!isLocked && currentFolder) {
                            setInlineFolderName(currentFolder.name);
                            setEditingFolderName(true);
                            setTimeout(() => folderNameInputRef.current?.select(), 0);
                          }
                        }}
                        data-testid="text-folder-name"
                      >
                        {currentFolder?.name}
                      </h1>
                    )
                  ) : (
                    // Location name - inline editable
                    editingLocationName ? (
                      <Input
                        ref={locationNameInputRef}
                        value={inlineLocationName}
                        onChange={(e) => setInlineLocationName(e.target.value)}
                        onBlur={() => {
                          if (inlineLocationName.trim() && inlineLocationName !== location?.name) {
                            updateLocationInlineMutation.mutate({ name: inlineLocationName.trim() });
                          }
                          setEditingLocationName(false);
                        }}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") {
                            if (inlineLocationName.trim() && inlineLocationName !== location?.name) {
                              updateLocationInlineMutation.mutate({ name: inlineLocationName.trim() });
                            }
                            setEditingLocationName(false);
                          } else if (e.key === "Escape") {
                            setEditingLocationName(false);
                          }
                        }}
                        className="text-xl font-semibold h-auto py-1 px-2 -ml-2"
                        autoFocus
                        data-testid="input-inline-location-name"
                      />
                    ) : (
                      <h1 
                        className={cn(
                          "text-xl font-semibold truncate",
                          !isLocked && "cursor-pointer hover:bg-muted/50 rounded px-2 py-1 -ml-2 transition-colors"
                        )}
                        onClick={() => {
                          if (!isLocked && location) {
                            setInlineLocationName(location.name);
                            setEditingLocationName(true);
                            setTimeout(() => locationNameInputRef.current?.select(), 0);
                          }
                        }}
                        data-testid="text-location-name"
                      >
                        {location?.name}
                      </h1>
                    )
                  )}
                  {!folderId && (
                    <p className="text-sm text-muted-foreground">
                      {folders?.length || 0} folders
                    </p>
                  )}
                </div>
              </div>
            </div>


            <div className="flex items-center gap-2 flex-shrink-0">
              {!isLocked && location && !folderId && (
                <Button onClick={() => setAddFolderOpen(true)} data-testid="button-add-folder">
                  <FolderPlus className="w-4 h-4 mr-2" />
                  Add Folder
                </Button>
              )}
            </div>
          </div>

          {/* Breadcrumbs */}
          {folderId && breadcrumbs && breadcrumbs.length > 0 && (
            <Breadcrumb>
              <BreadcrumbList>
                <BreadcrumbItem>
                  <BreadcrumbLink asChild>
                    <Link href={`/location/${location?.slug || locationId}`}>
                      <span className="flex items-center gap-1 cursor-pointer">
                        <Icon className="w-3.5 h-3.5" />
                        {location?.name}
                      </span>
                    </Link>
                  </BreadcrumbLink>
                </BreadcrumbItem>
                {breadcrumbs.map((crumb, idx) => (
                  <span key={crumb.id} className="contents">
                    <BreadcrumbSeparator />
                    <BreadcrumbItem>
                      {idx === breadcrumbs.length - 1 ? (
                        <BreadcrumbPage>{crumb.name}</BreadcrumbPage>
                      ) : (
                        <BreadcrumbLink asChild>
                          <Link href={`/location/${location?.slug || locationId}/${crumb.slug || crumb.id}`}>
                            <span className="cursor-pointer">{crumb.name}</span>
                          </Link>
                        </BreadcrumbLink>
                      )}
                    </BreadcrumbItem>
                  </span>
                ))}
              </BreadcrumbList>
            </Breadcrumb>
          )}

          {/* Loading State */}
          {isLoading && (
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3">
              {[1, 2, 3, 4, 5, 6].map((i) => (
                <Skeleton key={i} className="h-20" />
              ))}
            </div>
          )}

          {/* Folders List */}
          {!isLoading && folders && folders.length > 0 && (
            <div className="space-y-2">
              <p className="text-sm font-medium text-muted-foreground">
                {isDragging ? "Drop item into a folder" : `${folders.length} folders`}
              </p>
              <div className="grid grid-cols-1 gap-2 lg:grid-cols-2">
                  {[...folders].sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0)).map((folder) => {
                      const isDropTarget = dropTargetId === folder.id;
                      const canDrop = isDragging && draggedItem?.folderId !== folder.id;
                      const isFolderDragTarget = dragTargetFolder?.id === folder.id;
                      const isFolderDragSource = dragSourceFolder?.id === folder.id;
                      
                      return (
                        <Card
                          key={folder.id}
                          className={cn(
                            "hover-elevate cursor-pointer transition-colors",
                            isDropTarget && "bg-primary/10 ring-1 ring-primary",
                            canDrop && !isDropTarget && "ring-1 ring-dashed ring-muted-foreground/30",
                            isFolderDragTarget && "bg-primary/10 ring-1 ring-primary",
                            isFolderDragSource && "opacity-50"
                          )}
                          data-testid={`row-folder-${folder.id}`}
                          draggable={!isLocked && !isDragging}
                          onDragStart={() => !isLocked && handleFolderDragStart(folder)}
                          onDragEnd={() => handleFolderDragEnd()}
                          onDragOver={(e) => {
                            e.preventDefault();
                            if (!isLocked && dragSourceFolder) {
                              handleFolderDragOver(folder);
                            } else if (isDragging) {
                              handleDragOver(e, folder);
                            }
                          }}
                          onDragLeave={(e) => {
                            if (isDragging) {
                              handleDragLeave(e);
                            }
                          }}
                          onDrop={(e) => {
                            e.preventDefault();
                            if (!isLocked && dragSourceFolder) {
                              handleFolderDrop(folder);
                            } else if (isDragging) {
                              handleDrop(e, folder);
                            }
                          }}
                          onClick={() => {
                            if (!isDragging && !dragSourceFolder) {
                              navigate(`/location/${locationId}/${folder.slug || folder.id}`);
                            }
                          }}
                          {...(canEdit && isLocked ? longPressHandlers : {})}
                        >
                        <CardContent className="p-4 flex items-center justify-between gap-4">
                          <div className="flex items-center gap-3 min-w-0">
                            {!isLocked && (
                              <GripVertical className="w-4 h-4 text-muted-foreground flex-shrink-0 cursor-grab" />
                            )}
                            {/* Folder icon - clickable when unlocked */}
                            <Popover 
                              open={folderCardIconPickerOpenId === folder.id} 
                              onOpenChange={(open) => setFolderCardIconPickerOpenId(open ? folder.id : null)}
                            >
                              <PopoverTrigger asChild>
                                <button
                                  className={cn(
                                    "w-9 h-9 rounded-md bg-primary/10 flex items-center justify-center flex-shrink-0 transition-all",
                                    !isLocked && "cursor-pointer hover:ring-2 hover:ring-primary/50"
                                  )}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    if (!isLocked) {
                                      setFolderCardIconPickerOpenId(folder.id);
                                    }
                                  }}
                                  disabled={isLocked}
                                  data-testid={`button-folder-card-icon-${folder.id}`}
                                >
                                  {(() => {
                                    if (isDropTarget) {
                                      return <FolderInput className="w-4 h-4 text-primary" style={folder.iconColor ? { color: folder.iconColor } : undefined} />;
                                    }
                                    const FolderIcon = getFolderIcon(folder.icon);
                                    return <FolderIcon className="w-4 h-4 text-primary" style={folder.iconColor ? { color: folder.iconColor } : undefined} />;
                                  })()}
                                </button>
                              </PopoverTrigger>
                              <PopoverContent className="w-auto p-3" align="start" onClick={(e) => e.stopPropagation()}>
                                <div className="space-y-3">
                                  <p className="text-sm font-medium">Choose Icon</p>
                                  <div className="grid grid-cols-8 gap-1.5 max-h-32 overflow-y-auto">
                                    {folderIcons.map((iconItem) => {
                                      const IconComponent = iconItem.icon;
                                      const isSelected = folder.icon === iconItem.name;
                                      return (
                                        <button
                                          key={iconItem.name}
                                          type="button"
                                          onClick={() => {
                                            updateFolderCardMutation.mutate({ folderId: folder.id, data: { icon: iconItem.name } });
                                          }}
                                          className={cn(
                                            "w-8 h-8 rounded-md flex items-center justify-center transition-colors",
                                            isSelected ? "bg-primary text-primary-foreground" : "bg-muted hover:bg-muted/80"
                                          )}
                                        >
                                          <IconComponent className="w-4 h-4" />
                                        </button>
                                      );
                                    })}
                                  </div>
                                  <div className="border-t pt-3">
                                    <p className="text-sm font-medium mb-2">Color</p>
                                    <div className="flex flex-wrap gap-1.5">
                                      {[
                                        { name: "Default", value: null },
                                        { name: "Blue", value: "#3b82f6" },
                                        { name: "Green", value: "#22c55e" },
                                        { name: "Purple", value: "#a855f7" },
                                        { name: "Orange", value: "#f97316" },
                                        { name: "Red", value: "#ef4444" },
                                        { name: "Teal", value: "#14b8a6" },
                                        { name: "Pink", value: "#ec4899" },
                                        { name: "Indigo", value: "#6366f1" },
                                      ].map((colorOption) => (
                                        <button
                                          key={colorOption.name}
                                          type="button"
                                          onClick={() => {
                                            updateFolderCardMutation.mutate({ folderId: folder.id, data: { iconColor: colorOption.value } });
                                          }}
                                          className={cn(
                                            "w-6 h-6 rounded-md border transition-all",
                                            (folder.iconColor === colorOption.value || (!folder.iconColor && !colorOption.value))
                                              ? "ring-2 ring-primary ring-offset-1"
                                              : "hover:scale-110"
                                          )}
                                          style={{
                                            backgroundColor: colorOption.value || "hsl(var(--muted))",
                                            borderColor: colorOption.value ? colorOption.value : "hsl(var(--border))",
                                          }}
                                          title={colorOption.name}
                                        />
                                      ))}
                                    </div>
                                  </div>
                                </div>
                              </PopoverContent>
                            </Popover>
                            
                            {/* Folder name - clickable when unlocked */}
                            {editingFolderCardId === folder.id ? (
                              <Input
                                value={inlineFolderCardName}
                                onChange={(e) => setInlineFolderCardName(e.target.value)}
                                onBlur={() => {
                                  if (inlineFolderCardName.trim() && inlineFolderCardName !== folder.name) {
                                    updateFolderCardMutation.mutate({ folderId: folder.id, data: { name: inlineFolderCardName.trim() } });
                                  } else {
                                    setEditingFolderCardId(null);
                                  }
                                }}
                                onKeyDown={(e) => {
                                  if (e.key === "Enter") {
                                    if (inlineFolderCardName.trim() && inlineFolderCardName !== folder.name) {
                                      updateFolderCardMutation.mutate({ folderId: folder.id, data: { name: inlineFolderCardName.trim() } });
                                    } else {
                                      setEditingFolderCardId(null);
                                    }
                                  } else if (e.key === "Escape") {
                                    setEditingFolderCardId(null);
                                  }
                                }}
                                onClick={(e) => e.stopPropagation()}
                                className="font-medium h-auto py-1 px-2"
                                autoFocus
                                data-testid={`input-folder-card-name-${folder.id}`}
                              />
                            ) : (
                              <>
                              <span 
                                className={cn(
                                  "font-medium truncate",
                                  !isLocked && "cursor-pointer hover:bg-muted/50 rounded px-2 py-1 transition-colors"
                                )}
                                onClick={(e) => {
                                  if (!isLocked) {
                                    e.stopPropagation();
                                    setInlineFolderCardName(folder.name);
                                    setEditingFolderCardId(folder.id);
                                  }
                                }}
                                data-testid={`text-folder-card-name-${folder.id}`}
                              >
                                {folder.name}
                              </span>
                              {(folderAvailability[folder.id]?.reservedQuantity ?? 0) > 0 && (
                                <span className="ml-2 shrink-0 text-xs text-muted-foreground">
                                  {folderAvailability[folder.id]?.availableQuantity ?? 0} available, {folderAvailability[folder.id]?.reservedQuantity ?? 0} reserved
                                </span>
                              )}
                              </>
                            )}
                          </div>
                          <div className="flex items-center gap-1 flex-shrink-0">
                            {!isLocked && (
                              <Button
                                variant="ghost"
                                size="icon"
                                className="text-muted-foreground hover:text-destructive"
                                onClick={(e) => handleDeleteFolder(e, folder)}
                                data-testid={`button-delete-folder-${folder.id}`}
                              >
                                <Trash2 className="w-4 h-4" />
                              </Button>
                            )}
                            <ChevronRight className="w-4 h-4 text-muted-foreground" />
                          </div>
                        </CardContent>
                        </Card>
                      );
                    })}
              </div>
            </div>
          )}

          {/* Batch Action Bar */}
          {selectMode && selectedIds.size > 0 && (
            <div className="flex items-center justify-between gap-4 p-3 bg-primary/10 rounded-md border border-primary/20">
              <span className="text-sm font-medium">
                {selectedIds.size} item{selectedIds.size !== 1 ? "s" : ""} selected
              </span>
              <Button onClick={() => setBatchEditOpen(true)} data-testid="button-batch-edit">
                <Edit className="w-4 h-4 mr-2" />
                Edit Selected
              </Button>
            </div>
          )}

          {/* Search, Tag Filters and Sort Toggle */}
          {folderId && !isLoading && items && items.length > 0 && (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center gap-2">
                {/* In-folder search */}
                <div className="relative flex-1 min-w-[140px] max-w-[240px]">
                  <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
                  <Input
                    type="text"
                    placeholder="Search items..."
                    value={folderSearch}
                    onChange={(e) => setFolderSearch(e.target.value)}
                    className="h-8 pl-8 pr-8 text-sm"
                    data-testid="input-folder-search"
                  />
                  {folderSearch && (
                    <button
                      onClick={() => setFolderSearch("")}
                      className="absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                      data-testid="button-clear-folder-search"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  )}
                </div>
                
                <Button
                  variant={sortAlphabetically ? "secondary" : "outline"}
                  size="sm"
                  onClick={() => setSortAlphabetically(!sortAlphabetically)}
                  data-testid="button-sort-toggle"
                >
                  {sortAlphabetically ? (
                    <ArrowDownAZ className="w-4 h-4 mr-2" />
                  ) : (
                    <ArrowDownWideNarrow className="w-4 h-4 mr-2" />
                  )}
                  {sortAlphabetically ? "A-Z" : "Manual"}
                </Button>
                
                {allTags.length > 0 && (
                  <>
                    <div className="h-4 w-px bg-border" />
                    <Filter className="w-4 h-4 text-muted-foreground" />
                    {allTags.map((tag) => (
                      <Badge
                        key={tag}
                        variant={selectedTags.has(tag) ? "default" : "outline"}
                        className="cursor-pointer"
                        onClick={() => toggleTag(tag)}
                        data-testid={`badge-tag-${tag}`}
                      >
                        {tag}
                      </Badge>
                    ))}
                    {selectedTags.size > 0 && (
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={clearTagFilters}
                        data-testid="button-clear-tags"
                      >
                        <X className="w-3 h-3 mr-1" />
                        Clear
                      </Button>
                    )}
                  </>
                )}
              </div>
            </div>
          )}

          {/* Items List */}
          {folderId && !isLoading && ((items && items.length > 0) || (folderGroups && folderGroups.length > 0)) && (() => {
            const displayItems = filteredAndSortedItems;
            const groupedItems = new Map<string, { items: Item[], groupId?: string, sortOrder: number }>();
            const ungroupedItems: Item[] = [];

            // For Projects location folders, auto-group items as Staged/Unstaged
            if (isProjectsLocation && resolvedFolderId) {
              const stagedItems: Item[] = [];
              const unstagedItems: Item[] = [];
              displayItems.forEach((item) => {
                if (item.projectStatus === "van" || item.projectStatus === "on_site") {
                  unstagedItems.push(item);
                } else {
                  stagedItems.push(item);
                }
              });
              if (stagedItems.length > 0 || unstagedItems.length === 0) {
                groupedItems.set("Staged", { items: stagedItems, sortOrder: 0 });
              }
              if (unstagedItems.length > 0) {
                groupedItems.set("Unstaged", { items: unstagedItems, sortOrder: 1 });
              }
            } else {
              displayItems.forEach((item) => {
                if (item.groupName) {
                  const folderGroup = folderGroups?.find(g => g.name === item.groupName);
                  const existing = groupedItems.get(item.groupName) || { 
                    items: [], 
                    groupId: folderGroup?.id, 
                    sortOrder: folderGroup?.sortOrder ?? 0 
                  };
                  existing.items.push(item);
                  groupedItems.set(item.groupName, existing);
                } else {
                  ungroupedItems.push(item);
                }
              });
            }

            // Add empty groups from folderGroups that don't have items
            folderGroups?.forEach((group) => {
              if (!groupedItems.has(group.name)) {
                groupedItems.set(group.name, { items: [], groupId: group.id, sortOrder: group.sortOrder ?? 0 });
              }
            });

            // Create unified list of sections, groups and ungrouped items
            type ListEntry = 
              | { type: 'section'; section: FolderSection; sortOrder: number }
              | { type: 'group'; groupName: string; groupData: { items: Item[]; groupId?: string; sortOrder: number }; sortOrder: number }
              | { type: 'item'; item: Item; sortOrder: number };
            
            const unifiedList: ListEntry[] = [];
            
            // Add sections to unified list
            folderSections?.forEach((section) => {
              unifiedList.push({
                type: 'section',
                section,
                sortOrder: section.sortOrder,
              });
            });
            
            // Add groups to unified list
            groupedItems.forEach((groupData, groupName) => {
              unifiedList.push({
                type: 'group',
                groupName,
                groupData,
                sortOrder: groupData.sortOrder,
              });
            });
            
            // Add ungrouped items to unified list
            ungroupedItems.forEach((item) => {
              unifiedList.push({
                type: 'item',
                item,
                sortOrder: item.sortOrder ?? 0,
              });
            });
            
            // Sort unified list
            if (sortAlphabetically) {
              // When sorting alphabetically, keep sections in their sortOrder position
              // but sort groups and items alphabetically within sections
              
              // First, sort by sortOrder to establish base order
              unifiedList.sort((a, b) => a.sortOrder - b.sortOrder);
              
              // Find section boundaries and sort content within each boundary
              const result: ListEntry[] = [];
              let currentBatch: ListEntry[] = [];
              
              for (const entry of unifiedList) {
                if (entry.type === 'section') {
                  // Sort the current batch alphabetically and add to result
                  currentBatch.sort((a, b) => {
                    const nameA = a.type === 'group' ? a.groupName : a.type === 'item' ? a.item.name : '';
                    const nameB = b.type === 'group' ? b.groupName : b.type === 'item' ? b.item.name : '';
                    return nameA.localeCompare(nameB, undefined, { sensitivity: 'base' });
                  });
                  result.push(...currentBatch);
                  currentBatch = [];
                  
                  // Add the section itself
                  result.push(entry);
                } else {
                  currentBatch.push(entry);
                }
              }
              
              // Don't forget the last batch after the last section (or if no sections)
              currentBatch.sort((a, b) => {
                const nameA = a.type === 'group' ? a.groupName : a.type === 'item' ? a.item.name : '';
                const nameB = b.type === 'group' ? b.groupName : b.type === 'item' ? b.item.name : '';
                return nameA.localeCompare(nameB, undefined, { sensitivity: 'base' });
              });
              result.push(...currentBatch);
              
              // Replace unifiedList content
              unifiedList.length = 0;
              unifiedList.push(...result);
              
              // Also sort items within each group alphabetically
              groupedItems.forEach((groupData) => {
                groupData.items.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
              });
            } else {
              // Normal sort by sortOrder
              unifiedList.sort((a, b) => a.sortOrder - b.sortOrder);
            }

            const groupEntries = Array.from(groupedItems.entries());

            if (displayItems.length === 0 && groupEntries.length === 0) {
              return (
                <Card>
                  <CardContent className="p-6 text-center">
                    <p className="text-sm text-muted-foreground">
                      No items match the selected filters
                    </p>
                  </CardContent>
                </Card>
              );
            }

            return (
              <div className="space-y-2">
                <p className="text-sm font-medium text-muted-foreground">
                  {selectMode 
                    ? `Tap items to select (${selectedIds.size} selected)` 
                    : selectedTags.size > 0 
                      ? `${displayItems.length} of ${items?.length || 0} items`
                      : `${items?.length || 0} items${groupEntries.length > 0 ? `, ${groupEntries.length} groups` : ""}`}
                </p>
                <div 
                  className="grid grid-cols-1 gap-1 lg:grid-cols-2 items-start min-h-[100px]"
                  onDragOver={(e) => {
                    // Allow drop on blank space when dragging items/groups/sections
                    if ((dragSourceItem || draggedItem || dragSourceGroup || dragSourceSection) && !isLocked && !sortAlphabetically) {
                      e.preventDefault();
                      e.dataTransfer.dropEffect = "move";
                    }
                  }}
                  onDrop={(e) => {
                    // Handle drop on blank space - move to end of list
                    if (!folderId || isLocked || sortAlphabetically) return;
                    
                    const hasActiveDrag = dragSourceItem || draggedItem || dragSourceGroup || dragSourceSection;
                    if (!hasActiveDrag) return;
                    
                    e.preventDefault();
                    
                    // Build the unified list for reordering
                    const allEntries: Array<{ type: 'section' | 'group' | 'item'; id: string; sortOrder: number }> = [];
                    
                    folderSections?.forEach(s => {
                      allEntries.push({ type: 'section', id: s.id, sortOrder: s.sortOrder });
                    });
                    
                    folderGroups?.forEach(g => {
                      allEntries.push({ type: 'group', id: g.id, sortOrder: g.sortOrder ?? 0 });
                    });
                    
                    items?.filter(i => !i.groupName).forEach(i => {
                      allEntries.push({ type: 'item', id: i.id, sortOrder: i.sortOrder ?? 0 });
                    });
                    
                    allEntries.sort((a, b) => a.sortOrder - b.sortOrder);
                    
                    // Find what's being dragged and move it to the end
                    let sourceType: 'section' | 'group' | 'item' | null = null;
                    let sourceId: string | null = null;
                    
                    if (dragSourceSection) {
                      sourceType = 'section';
                      sourceId = dragSourceSection.id;
                    } else if (dragSourceGroup) {
                      sourceType = 'group';
                      sourceId = dragSourceGroup.groupId;
                    } else if (dragSourceItem || draggedItem) {
                      sourceType = 'item';
                      sourceId = (dragSourceItem || draggedItem)?.id || null;
                    }
                    
                    if (!sourceType || !sourceId) return;
                    
                    const sourceIndex = allEntries.findIndex(e => e.type === sourceType && e.id === sourceId);
                    if (sourceIndex !== -1) {
                      const [removed] = allEntries.splice(sourceIndex, 1);
                      allEntries.push(removed); // Move to end
                    }
                    
                    const orderedList = allEntries.map(e => ({ type: e.type, id: e.id }));
                    reorderFolderContentsMutation.mutate({ folderId: resolvedFolderId!, orderedList });
                    
                    // Clean up drag state
                    setDragSourceItem(null);
                    setDraggedItem(null);
                    setDragSourceGroup(null);
                    setDragTargetGroup(null);
                    setDragSourceSection(null);
                    setDragTargetSection(null);
                    setItemDropTargetSection(null);
                  }}
                >
                      {unifiedList.map((entry) => {
                        if (entry.type === 'section') {
                          return (
                            <SectionDivider
                              key={`section-${entry.section.id}`}
                              section={entry.section}
                              draggable={!isLocked && !sortAlphabetically}
                              isDragTarget={dragTargetSection?.id === entry.section.id}
                              isItemDropTarget={itemDropTargetSection?.id === entry.section.id}
                              onDragStart={() => handleSectionDragStart(entry.section)}
                              onDragEnd={handleSectionDragEnd}
                              onDragOver={() => handleSectionDragOver(entry.section)}
                              onDrop={() => handleSectionDrop(entry.section)}
                              onItemDragOver={(e) => {
                                if ((dragSourceItem || draggedItem || dragSourceGroup) && !isLocked && !sortAlphabetically) {
                                  e.preventDefault();
                                  e.stopPropagation();
                                  setItemDropTargetSection(entry.section);
                                }
                              }}
                              onItemDragLeave={() => setItemDropTargetSection(null)}
                              onItemDrop={(e) => {
                                e.preventDefault();
                                e.stopPropagation();
                                handleItemDropOnSection(entry.section);
                              }}
                              hideDragHandle={sortAlphabetically}
                            />
                          );
                        } else if (entry.type === 'group') {
                          const { groupName, groupData } = entry;
                          return (
                            <div key={`group-${groupName}`} className="rounded-lg border border-dashed border-muted-foreground/30 p-1">
                              <GroupedItemRow
                                groupName={groupName}
                                groupId={groupData.groupId}
                                folderId={folderId}
                                items={groupData.items}
                                onEdit={handleEditItem}
                                onDuplicate={handleDuplicateItem}
                                onMove={handleMoveItem}
                                selectable={selectMode}
                                selectedIds={selectedIds}
                                onSelectChange={handleItemSelectChange}
                                isDropTarget={dropTargetGroup === groupName}
                                onDragOver={(e) => handleGroupDragOver(e, groupName)}
                                onDragLeave={handleGroupDragLeave}
                                onDrop={(e) => handleGroupDrop(e, groupName)}
                                onItemDragStart={(item) => setDraggedItem(item)}
                                onItemDragEnd={() => setDraggedItem(null)}
                                onParentTouchDragOver={handleTouchDragOver}
                                onParentTouchDrop={handleTouchDrop}
                                draggable={!isLocked && !!groupData.groupId}
                                isDragTarget={dragTargetGroup?.groupId === groupData.groupId}
                                isGroupBeingDragged={!!dragSourceGroup}
                                onGroupDragStart={() => groupData.groupId && handleGroupReorderDragStart(groupData.groupId, groupName)}
                                onGroupDragEnd={handleGroupReorderDragEnd}
                                onGroupDragOver={() => groupData.groupId && handleGroupReorderDragOver(groupData.groupId, groupName)}
                                onGroupDrop={() => groupData.groupId && handleGroupReorderDrop(groupData.groupId)}
                                defaultExpanded={!!(highlightItemId && groupData.items.some(item => item.id === highlightItemId))}
                                highlightItemId={highlightItemId || undefined}
                                hideDragHandle={sortAlphabetically}
                              />
                            </div>
                          );
                        } else {
                          const { item } = entry;
                          return (
                            <Card 
                              key={item.id} 
                              className={cn(
                                "hover-elevate overflow-hidden",
                                dragTargetItem?.id === item.id && "ring-2 ring-primary",
                                dragSourceGroup && "ring-1 ring-dashed ring-muted-foreground/30",
                                dropTargetGroup === "__ungrouped__" && "ring-2 ring-primary bg-primary/10"
                              )}
                              data-drop-target="true"
                              data-drop-id={item.id}
                              data-drop-type="item"
                              onDragOver={(e) => {
                                // Handle group being dragged over an item (only in manual sort mode)
                                if (dragSourceGroup && !sortAlphabetically) {
                                  e.preventDefault();
                                  e.stopPropagation();
                                  e.dataTransfer.dropEffect = "move";
                                  setDragTargetItem(item);
                                } else if (draggedItem && draggedItem.groupName) {
                                  // Handle grouped item being dragged over ungrouped item (to ungroup it)
                                  e.preventDefault();
                                  e.stopPropagation();
                                  e.dataTransfer.dropEffect = "move";
                                  setDropTargetGroup("__ungrouped__");
                                } else if (!isLocked && !selectMode && dragSourceItem && !sortAlphabetically) {
                                  e.preventDefault();
                                  e.stopPropagation();
                                  handleItemDragOver(item);
                                }
                              }}
                              onDragLeave={() => {
                                if (dragSourceGroup) {
                                  setDragTargetItem(null);
                                }
                                if (dropTargetGroup === "__ungrouped__") {
                                  setDropTargetGroup(null);
                                }
                              }}
                              onDrop={(e) => {
                                e.preventDefault();
                                e.stopPropagation();
                                // Handle dropping a grouped item onto ungrouped area to ungroup it
                                if (draggedItem && draggedItem.groupName) {
                                  setDropTargetGroup(null);
                                  changeItemGroupMutation.mutate({ 
                                    itemId: draggedItem.id, 
                                    groupName: null 
                                  });
                                  setDraggedItem(null);
                                  return;
                                }
                                // Handle dropping a group onto an item (only in manual sort mode)
                                if (dragSourceGroup && folderId && !sortAlphabetically) {
                                  // Build new ordered list with group inserted at item's position
                                  const targetIndex = unifiedList.findIndex(
                                    entry => entry.type === 'item' && entry.item.id === item.id
                                  );
                                  const sourceIndex = unifiedList.findIndex(
                                    entry => entry.type === 'group' && entry.groupData.groupId === dragSourceGroup.groupId
                                  );
                                  
                                  if (targetIndex !== -1 && sourceIndex !== -1 && targetIndex !== sourceIndex) {
                                    const newList = [...unifiedList];
                                    const [removed] = newList.splice(sourceIndex, 1);
                                    // After removing source, if source was before target, target shifted left by 1
                                    const insertIndex = sourceIndex < targetIndex ? targetIndex - 1 : targetIndex;
                                    newList.splice(insertIndex, 0, removed);
                                    
                                    const orderedList = newList.map(entry => {
                                      if (entry.type === 'section') {
                                        return { type: 'section' as const, id: entry.section.id };
                                      } else if (entry.type === 'group') {
                                        return { type: 'group' as const, id: entry.groupData.groupId! };
                                      } else {
                                        return { type: 'item' as const, id: entry.item.id };
                                      }
                                    }).filter(e => e.id);
                                    
                                    reorderFolderContentsMutation.mutate({ folderId: resolvedFolderId!, orderedList });
                                  }
                                  setDragSourceGroup(null);
                                  setDragTargetItem(null);
                                } else {
                                  handleItemDrop(item);
                                }
                              }}
                            >
                              <CardContent className="p-1">
                                <ItemRow
                                  item={item}
                                  selectable={selectMode}
                                  selected={selectedIds.has(item.id)}
                                  onSelectChange={(selected) => handleItemSelectChange(item.id, selected)}
                                  onEdit={handleEditItem}
                                  onDuplicate={handleDuplicateItem}
                                  onMove={handleMoveItem}
                                  draggable={!isLocked && !sortAlphabetically}
                                  onDragStart={(item) => {
                                    handleItemDragStart(item);
                                    setDraggedItem(item);
                                  }}
                                  onDragEnd={() => {
                                    handleItemDragEnd();
                                    setDraggedItem(null);
                                  }}
                                  onDragOver={handleItemDragOver}
                                  onDrop={handleItemDrop}
                                  isDragTarget={dragTargetItem?.id === item.id}
                                  onTouchDragOver={handleTouchDragOver}
                                  onTouchDrop={handleTouchDrop}
                                  isHighlighted={highlightItemId === item.id}
                                  hideDragHandle={sortAlphabetically}
                                  hideProjectStatus={isProjectsLocation}
                                />
                              </CardContent>
                            </Card>
                          );
                        }
                      })}
                      {isDragging && draggedItem?.groupName && (
                        <div
                          className={cn(
                            "col-span-full px-3 py-2 rounded-md transition-colors flex items-center gap-2",
                            dropTargetGroup === "__ungrouped__" && "bg-primary/10 ring-1 ring-primary",
                            "ring-1 ring-dashed ring-muted-foreground/30"
                          )}
                          data-drop-target="true"
                          data-drop-id="__ungrouped__"
                          data-drop-type="ungrouped"
                          onDragOver={(e) => {
                            e.preventDefault();
                            e.stopPropagation();
                            if (draggedItem && draggedItem.groupName) {
                              e.dataTransfer.dropEffect = "move";
                              setDropTargetGroup("__ungrouped__");
                            }
                          }}
                          onDragLeave={(e) => {
                            e.preventDefault();
                            if (dropTargetGroup === "__ungrouped__") {
                              setDropTargetGroup(null);
                            }
                          }}
                          onDrop={(e) => {
                            e.preventDefault();
                            e.stopPropagation();
                            setDropTargetGroup(null);
                            if (draggedItem && draggedItem.groupName) {
                              changeItemGroupMutation.mutate({ 
                                itemId: draggedItem.id, 
                                groupName: null 
                              });
                            }
                            setDraggedItem(null);
                          }}
                          data-testid="drop-zone-ungrouped"
                        >
                          <span className="text-sm font-medium text-muted-foreground">
                            Drop here to remove from group
                          </span>
                        </div>
                      )}
                </div>
              </div>
            );
          })()}

          {/* Empty States */}
          {!isLoading && !folderId && (!folders || folders.length === 0) && (
            <Card>
              <CardContent className="p-8 text-center">
                <div className="w-16 h-16 rounded-full bg-muted mx-auto flex items-center justify-center mb-4">
                  <Folder className="w-8 h-8 text-muted-foreground" />
                </div>
                <h3 className="font-medium text-lg">No folders yet</h3>
                <p className="text-sm text-muted-foreground mt-1">
                  This location doesn't have any folders
                </p>
              </CardContent>
            </Card>
          )}

          {folderId && !isLoading && (!items || items.length === 0) && (!folders || folders.length === 0) && (!folderGroups || folderGroups.length === 0) && reservedItems.length === 0 && (
            <Card>
              <CardContent className="p-8 text-center">
                <div className="w-16 h-16 rounded-full bg-muted mx-auto flex items-center justify-center mb-4">
                  <Package className="w-8 h-8 text-muted-foreground" />
                </div>
                <h3 className="font-medium text-lg">No items yet</h3>
                <p className="text-sm text-muted-foreground mt-1">
                  {isLocked ? "Unlock to add items to this folder" : "Click \"Add Item\" to get started"}
                </p>
              </CardContent>
            </Card>
          )}

          {!isLoading && reservedItems.length > 0 && (
            <section className="space-y-3 border-t border-border/70 pt-5" aria-labelledby="reserved-project-items-heading">
              <div className="flex items-center justify-between gap-3">
                <div>
                  <h2 id="reserved-project-items-heading" className="text-base font-semibold">Reserved for projects</h2>
                  <p className="mt-0.5 text-sm text-muted-foreground">Committed stock stays visible, but cannot be used here.</p>
                </div>
                <Badge variant="secondary">{reservedItems.length}</Badge>
              </div>
              <div className="space-y-1.5">
                {reservedItems.map((item) => (
                  <ReservedItemRow key={item.id} item={item} />
                ))}
              </div>
            </section>
          )}
        </div>
      </div>


      {location && (
        <AddFolderModal
          open={addFolderOpen}
          onOpenChange={setAddFolderOpen}
          locationId={location.id}
          parentFolderId={resolvedFolderId}
        />
      )}

      <EditItemModal
        open={editItemOpen}
        onOpenChange={setEditItemOpen}
        item={editingItem}
      />

      <BatchEditModal
        open={batchEditOpen}
        onOpenChange={setBatchEditOpen}
        selectedItems={selectedItems}
        onComplete={handleBatchComplete}
      />

      {resolvedFolderId && (
        <MoveItemsModal
          open={moveItemsOpen}
          onOpenChange={(open) => {
            setMoveItemsOpen(open);
            if (!open) setSingleMoveItemId(null);
          }}
          itemIds={moveItemIds}
          currentFolderId={resolvedFolderId}
          onSuccess={() => {
            clearSelection();
            setSingleMoveItemId(null);
          }}
        />
      )}

      {editingFolder && (
        <EditFolderModal
          open={editFolderOpen}
          onOpenChange={(open) => {
            setEditFolderOpen(open);
            if (!open) {
              setEditingFolder(null);
            }
          }}
          folder={editingFolder}
        />
      )}

      {resolvedFolderId && (
        <AddGroupModal
          open={addGroupOpen}
          onOpenChange={setAddGroupOpen}
          folderId={resolvedFolderId}
        />
      )}

      {resolvedFolderId && (
        <AlertDialog open={addSectionOpen} onOpenChange={setAddSectionOpen}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>Add Section</AlertDialogTitle>
              <AlertDialogDescription>
                Sections are visual dividers that help organize groups and items in your folder.
              </AlertDialogDescription>
            </AlertDialogHeader>
            <div className="py-4">
              <Input
                placeholder="Section name"
                value={newSectionName}
                onChange={(e) => setNewSectionName(e.target.value)}
                data-testid="input-section-name"
              />
            </div>
            <AlertDialogFooter>
              <AlertDialogCancel onClick={() => setNewSectionName("")}>Cancel</AlertDialogCancel>
              <AlertDialogAction
                onClick={() => {
                  if (newSectionName.trim()) {
                    createSectionMutation.mutate({ folderId: resolvedFolderId!, name: newSectionName.trim() });
                  }
                }}
                disabled={!newSectionName.trim() || createSectionMutation.isPending}
                data-testid="button-create-section"
              >
                {createSectionMutation.isPending ? "Creating..." : "Create"}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      )}

      {resolvedFolderId && currentFolder && (
        <CSVImportModal
          open={csvImportOpen}
          onOpenChange={setCsvImportOpen}
          folderId={resolvedFolderId}
          folderName={currentFolder.name}
          onSuccess={() => {
            invalidatePageData();
            queryClient.invalidateQueries({ queryKey: ["/api/items", { folderId: resolvedFolderId }] });
          }}
        />
      )}

      {location && (
        <EditLocationModal
          open={editLocationOpen}
          onOpenChange={setEditLocationOpen}
          location={location}
          onDelete={() => {
            setEditLocationOpen(false);
            setDeleteLocationOpen(true);
          }}
        />
      )}

      <AlertDialog open={deleteLocationOpen} onOpenChange={setDeleteLocationOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete location?</AlertDialogTitle>
            <AlertDialogDescription>
              This action cannot be undone. Make sure the location has no folders before deleting.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => location && deleteLocationMutation.mutate(location.id)}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            >
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={deleteItemsDialogOpen} onOpenChange={setDeleteItemsDialogOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete {selectedIds.size} item(s)?</AlertDialogTitle>
            <AlertDialogDescription>
              This action cannot be undone. The selected items will be permanently deleted.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                deleteItemsMutation.mutate(Array.from(selectedIds));
                setDeleteItemsDialogOpen(false);
              }}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              data-testid="button-confirm-delete-items"
            >
              {deleteItemsMutation.isPending ? "Deleting..." : "Delete"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

export { LocationPage as LocationPageContent };
