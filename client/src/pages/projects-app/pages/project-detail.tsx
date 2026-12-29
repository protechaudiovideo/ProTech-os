import { LayoutRow } from '@/components/ui/layout-stack';
import { PageTools } from '@/shell/PageTools';
import { queryClient as osClient } from "@/lib/queryClient";
import type { AuthState } from "@/lib/types";
import { ProjectLabor, LaborLine } from "../components/project-labor";
import { BenchTests } from '@/pages/proposals/pages/engineering/BenchTests';
import { EditIcon } from "@/components/ds/edit-icon";
import { LoadError } from '@/components/load-error';
import { equipmentStatusLabel } from "@shared/projects/equipment-status";
import { useJobLink } from "@/components/job-link";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { z } from "zod";
import { useIsPhone } from "@/components/ds/use-phone";
import { useParams, Link, useLocation } from "wouter";
import { useQuery, useMutation } from "@tanstack/react-query";
import { useState, useEffect, useLayoutEffect, useRef, useCallback } from "react";
import { Card, CardContent } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Button } from "@/components/ui/button";
import { ProjectRooms, projectRooms, roomName } from "../components/project-rooms";
import { ProjectShortcuts } from "../components/project-shortcuts";
import { Badge } from "@/components/ui/badge";
import { StatusBadge } from "@/components/ds";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
  DropdownMenuSeparator,
} from "@/components/ui/dropdown-menu";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import {
  Search,
  MoreHorizontal,
  FileDown,
  Copy,
  Archive,
  Trash2,
  Package,
  HelpCircle,
  CheckCircle2,
  Wrench,
  ChevronDown,
  ChevronRight,
  Plus,
  Check,
  ChevronsUpDown,
  X,
  XCircle,
  ClipboardList,
  RefreshCw,
  MapPin,
  FileText,
  Server,
  CalendarSearch,
  Filter,
  Loader2,
  Sparkles,
  Camera,
} from "lucide-react";
import { Textarea } from "@/components/ui/textarea";
import { createPortal } from "react-dom";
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
import type { Project, Item, ProjectWithStats, DropdownOption } from "@shared/schema/projects";
import { JobInventoryLink } from "@/pages/inventory-app/components/reservations";
import { ItemDrawer } from "@/pages/projects-app/components/item-drawer";
import { MaterialsPath } from "../components/materials-path";
import { MaterialsTable } from "@/pages/projects-app/components/materials-table";
import { DeviceSummaryList } from "@/pages/projects-app/components/device-summary";
import { ProjectContactDetails } from "@/pages/projects-app/components/project-contact-details";
import { FormattedScope } from "@/pages/projects-app/components/formatted-scope";
import { apiRequest, queryClient } from "@/pages/projects-app/lib/queryClient";
import { aggregateDeviceSummaries, filterDeviceSummaries } from "@/pages/projects-app/lib/device-summary";
import { sortStatusOptionsForDisplay } from "@/pages/projects-app/lib/dropdown-options";
import { useToast } from "@/hooks/use-toast";
import { projectPaths } from "@/pages/projects-app/lib/project-urls";
import { useIsMobile } from "@/pages/projects-app/hooks/use-mobile";
import { useAuth } from "@/pages/projects-app/hooks/use-auth";
import { useFeatureSettings } from "@/pages/projects-app/hooks/use-feature-settings";
import { visibleProjectItems } from "@shared/projects/item-visibility";

export default function ProjectDetail({ canSeePhotos }: { canSeePhotos: boolean }) {
  const { id: routeId } = useParams<{ id: string }>();
  const [, navigate] = useLocation();
  const { data: projects, isLoading, error, refetch } = useQuery<ProjectWithStats[]>({
    queryKey: ["/api/projects"],
  });
  const paths = projectPaths(projects || []);
  const resolved = useRef<{ route: string; id: string } | undefined>(undefined);
  const project = projects?.find(p => p.id === routeId)
    || projects?.find(p => paths.get(p.id) === `/projects/${routeId}`)
    || (resolved.current?.route === routeId
      ? projects?.find(p => p.id === resolved.current?.id) : undefined);
  if (project) resolved.current = { route: routeId, id: project.id };
  const canonicalPath = project ? paths.get(project.id) : undefined;
  useEffect(() => {
    if (canonicalPath && canonicalPath !== `/projects/${routeId}`) {
      navigate(canonicalPath, { replace: true });
    }
  }, [canonicalPath, routeId, navigate]);
  if (isLoading) return <div className="p-6">Loading project…</div>;
  if (error) return <LoadError label="this project" error={error} retry={() => void refetch()} />;
  if (!project) return <div className="p-6">Project not found. <Link href="/">Back to projects</Link></div>;
  return <ProjectDetailContent key={project.id} id={project.id} canSeePhotos={canSeePhotos} />;
}

function ProjectDetailContent({ id, canSeePhotos }: { id: string; canSeePhotos: boolean }) {
  const [, navigate] = useLocation();
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedItemId, setSelectedItemId] = useState<string | null>(null);
  const [isCreatingItem, setIsCreatingItem] = useState(false);
  const [expandedGroups, setExpandedGroups] = useState<Set<string>>(new Set());
  const [projectMenuOpen, setProjectMenuOpen] = useState(false);
  const isMobile = useIsMobile();
  const { canEditProjects: canEdit } = useAuth();
  const [editRequested, setIsEditMode] = useState(false);
  const isEditMode = canEdit && editRequested;
  const [selectedItems, setSelectedItems] = useState<Set<string>>(new Set());
  const [showDeleteDialog, setShowDeleteDialog] = useState(false);
  const [activeFilter, setActiveFilter] = useState<string | null>(null);
  const [statusFilter, setStatusFilter] = useState<string | null>(null);
  const [plannedLabor, setPlannedLabor] = useState(true);
  // Remember the room only on this history entry. A new visit starts at All rooms.
  const [selectedRoom, setSelectedRoom] = useState<string | null>(() => {
    const saved = window.history.state?.projectRoom;
    return saved?.id === id && typeof saved.name === "string" ? saved.name : null;
  });
  const [readOnlyItem, setReadOnlyItem] = useState(true);
  const materials = useRef<HTMLDivElement>(null);
  const rowAnchor = useRef<{ testId: string; center: number } | null>(null);
  // Compact rows grow into editors. Keep the same material under the user's eye.
  function changeEditing(edit: boolean) {
    if (phone && materials.current && materials.current.getBoundingClientRect().top < 0) {
      const rows = Array.from(materials.current.querySelectorAll<HTMLElement>('[data-testid^="row-item-"]'))
        .map(el => ({ testId: el.dataset.testid!, rect: el.getBoundingClientRect() }))
        .filter(({ rect }) => rect.height && rect.top < innerHeight && rect.bottom > 0)
        .map(({ testId, rect }) => ({ testId, center: (rect.top + rect.bottom) / 2 }));
      rowAnchor.current = rows.sort((a,b) => Math.abs(a.center - innerHeight / 2) - Math.abs(b.center - innerHeight / 2))[0] ?? null;
    }
    setIsEditMode(edit);
  }
  useLayoutEffect(() => {
    const anchor = rowAnchor.current;
    rowAnchor.current = null;
    if (!anchor || !materials.current) return;
    const rect = Array.from(materials.current.querySelectorAll<HTMLElement>('[data-testid^="row-item-"]'))
      .find(el => el.dataset.testid === anchor.testId && el.offsetHeight)?.getBoundingClientRect();
    if (rect) window.scrollBy({top: (rect.top + rect.bottom) / 2 - anchor.center, behavior: 'instant'});
  }, [isEditMode]);
  const [itemView, setItemView] = useState<"system" | "devices">("system");
  const jobLink = useJobLink("projects", id);
  const phone = useIsPhone();
  const [scopeOpen, setScopeOpen] = useState(false);
  const [editingScope, setEditingScope] = useState(false);
  const [scopeText, setScopeText] = useState("");
  const [renamingGroup, setRenamingGroup] = useState<{ field: "system" | "location"; oldValue: string } | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const [editingName, setEditingName] = useState(false);
  const [nameText, setNameText] = useState("");
  const { toast } = useToast();
  const { features, isLoading: featureSettingsLoading } = useFeatureSettings();
  const packageSyncReady = Boolean(features);
  const packageSyncEnabled = Boolean(features?.package_sync);
  const calendarSyncEnabled = Boolean(features?.calendar_sync);
  const exportsEnabled = Boolean(features?.exports);
  const aiScopeFormattingEnabled = Boolean(features?.ai_scope_formatting);

  const formatScopeMutation = useMutation({
    mutationFn: async (scope: string) => {
      if (!aiScopeFormattingEnabled) throw new Error("AI scope formatting is disabled in Settings.");
      const response = await apiRequest("POST", `/api/projects/${id}/format-scope`, { scope });
      return response.json() as Promise<{ formatted: string }>;
    },
    onSuccess: ({ formatted }) => {
      setScopeText(formatted);
      toast({
        title: "Scope formatted",
        description: "Review the formatted scope, then save when it looks right.",
      });
    },
    onError: (error: Error) => {
      toast({
        title: "Could not format scope",
        description: error.message || "Try again in a moment.",
        variant: "destructive",
      });
    },
  });

  const toggleSelect = (itemId: string) => {
    setSelectedItems(prev => {
      const newSelected = new Set(prev);
      if (newSelected.has(itemId)) {
        newSelected.delete(itemId);
      } else {
        newSelected.add(itemId);
      }
      return newSelected;
    });
  };

  const batchSelect = (itemIds: string[], selected: boolean) => {
    setSelectedItems(prev => {
      const newSelected = new Set(prev);
      itemIds.forEach(id => {
        if (selected) newSelected.add(id);
        else newSelected.delete(id);
      });
      return newSelected;
    });
  };

  const [bulkMenuOpen, setBulkMenuOpen] = useState(false);

  const exitEditMode = () => {
    changeEditing(false);
    setSelectedItems(new Set());
    setBulkMenuOpen(false);
  };

  const changeItemView = (view: "system" | "devices") => {
    if (view === "devices") {
      exitEditMode();
      setSelectedItemId(null);
    }
    setItemView(view);
  };

  const deleteItemsMutation = useMutation({
    mutationFn: async (itemIds: string[]) => {
      const count = itemIds.length;
      await Promise.all(itemIds.map(itemId => apiRequest("DELETE", `/api/items/${itemId}`)));
      return count;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/projects", id, "items"] });
      queryClient.invalidateQueries({ queryKey: ["/api/projects", id] });
      queryClient.invalidateQueries({ queryKey: ["/api/projects"] });
      setSelectedItems(new Set());
    },
    onError: () => {
      toast({
        title: "Error",
        description: "Failed to delete items",
        variant: "destructive",
      });
    },
  });

  const deleteProjectMutation = useMutation({
    mutationFn: async () => {
      return apiRequest("DELETE", `/api/projects/${id}`);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/projects"] });
      navigate("/");
    },
    onError: () => {
      toast({
        title: "Error",
        description: "Failed to delete project. You may not have permission.",
        variant: "destructive",
      });
    },
  });

  const updateProjectMutation = useMutation({
    mutationFn: async (updates: Partial<Project>) => {
      return apiRequest("PATCH", `/api/projects/${id}`, updates);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/projects", id] });
      queryClient.invalidateQueries({ queryKey: ["/api/projects"] });
      queryClient.invalidateQueries({ queryKey: ["/api/projects", id, "technician-checklist"] });
    },
    onError: () => {
      toast({
        title: "Error",
        description: "Failed to update project.",
        variant: "destructive",
      });
    },
  });

  const duplicateProjectMutation = useMutation({
    mutationFn: async () => {
      const response = await apiRequest("POST", `/api/projects/${id}/duplicate`);
      return response.json();
    },
    onSuccess: (data: any) => {
      queryClient.invalidateQueries({ queryKey: ["/api/projects"] });
      navigate(`/projects/${data.id}`);
    },
    onError: () => {
      toast({
        title: "Error",
        description: "Failed to duplicate project.",
        variant: "destructive",
      });
    },
  });

  const { data: auth } = useQuery<AuthState>({ queryKey: ["/api/auth/state"] }, osClient);
  const showPrices = auth?.user?.isAdmin === true;
  const exportToCSV = () => {
    if (!exportsEnabled) {
      toast({
        title: "Exports are disabled",
        description: "An administrator can enable exports from Settings.",
      });
      return;
    }
    if (!items || items.length === 0) {
      toast({
        title: "No items",
        description: "There are no items to export.",
        variant: "destructive",
      });
      return;
    }
    const headers = ["Item Name", "System", "Qty Required", "Qty Ordered", ...(showPrices ? ["Cost", "Extended Cost"] : []), "Item Status", "Pickup Status", "Installed", "Vendor", "Pickup Location"];
    const csvContent = [
      headers.join(","),
      ...items.map(item => [
        `"${(item.itemName || "").replace(/"/g, '""')}"`,
        `"${item.system || ""}"`,
        item.qtyRequired || 0,
        item.qtyOrdered || 0,
        ...(showPrices ? [item.costPerUnit || 0, item.extendedCost || 0] : []),
        `"${item.lastUpdatedStatus1 || ""}"`,
        item.inBinReady || "No",
        item.installed || "No",
        `"${item.vendor || ""}"`,
        `"${item.pickupLocation1 || ""}"`
      ].join(","))
    ].join("\n");
    const blob = new Blob([csvContent], { type: "text/csv" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${project?.name || "project"}-items.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const markComplete = () => {
    updateProjectMutation.mutate({ status: "Complete" });
  };

  const markActive = () => {
    updateProjectMutation.mutate({ status: "Active" });
  };

  const archiveProject = () => {
    updateProjectMutation.mutate({ status: "Archived" });
  };

  const { data: project, isLoading: projectLoading, error: projectError, refetch: retryProject } = useQuery<ProjectWithStats>({
    queryKey: ["/api/projects", id],
  });

  const { data: items, isLoading: itemsLoading, error: itemError, refetch: retryItems, dataUpdatedAt: itemsRevision } = useQuery<Item[]>({
    queryKey: ["/api/projects", id, "items"],
    enabled: !!id,
  });

  const { data: dropdownOptions = [] } = useQuery<DropdownOption[]>({
    queryKey: ["/api/dropdown-options"],
  });

  interface PackageMatch {
    itemId: string;
    itemName: string;
    packageName: string;
    trackingNumber: string;
    carrier: string;
    packageStatus: string;
    mappedStatus: string;
    updated: boolean;
    score: number;
  }

  const syncCalendarMutation = useMutation({
    mutationFn: async () => {
      if (!calendarSyncEnabled) throw new Error("Calendar sync is disabled in Settings.");
      const res = await apiRequest("POST", `/api/projects/${id}/sync-calendar`);
      return res.json() as Promise<{ found: boolean; eventTitle?: string; message?: string }>;
    },
    onSuccess: (data) => {
      queryClient.invalidateQueries({ queryKey: ["/api/projects", id] });
      queryClient.invalidateQueries({ queryKey: ["/api/projects"] });
      toast({
        title: data.found ? "Client info found" : "No match found",
        description: data.found
          ? `Pulled client details from calendar event "${data.eventTitle}"`
          : data.message || "No matching calendar event with client details",
      });
    },
    onError: (error: any) => {
      toast({
        title: "Calendar sync failed",
        description: error?.message || "Could not check Google Calendar",
        variant: "destructive",
      });
    },
  });

  const syncPackagesMutation = useMutation({
    mutationFn: async () => {
      if (!packageSyncEnabled) throw new Error("Package sync is disabled in Settings.");
      const res = await apiRequest("POST", `/api/projects/${id}/sync-packages`);
      return res.json() as Promise<{ matches: PackageMatch[]; synced: number; disabled?: boolean; message?: string }>;
    },
    onSuccess: (data) => {
      if (data.disabled) {
        toast({
          title: "Package sync is off",
          description: data.message || "Enable Package Tracker sync in Settings to run it.",
        });
        return;
      }
      if (data.synced > 0) {
        queryClient.invalidateQueries({ queryKey: ["/api/projects", id, "items"] });
        queryClient.invalidateQueries({ queryKey: ["/api/projects", id] });
        queryClient.invalidateQueries({ queryKey: ["/api/projects"] });
        toast({
          title: "Packages synced",
          description: `${data.synced} item${data.synced === 1 ? "" : "s"} updated from package tracker`,
        });
      }
      setPackageMatches(data.matches);
    },
    onError: () => {
      hasSynced.current = null;
    },
  });

  const [packageMatches, setPackageMatches] = useState<PackageMatch[]>([]);
  const hasSynced = useRef<string | null>(null);

  const packageMatchMap = new Map<string, PackageMatch>();
  for (const m of packageMatches) {
    packageMatchMap.set(m.itemId, m);
  }

  useEffect(() => {
    if (id && hasSynced.current !== id) {
      setPackageMatches([]);
    }
  }, [id]);

  useEffect(() => {
    if (canEdit && packageSyncReady && packageSyncEnabled && id && items && items.length > 0 && hasSynced.current !== id && !syncPackagesMutation.isPending) {
      hasSynced.current = id;
      syncPackagesMutation.mutate();
    }
  }, [canEdit, id, items?.length, packageSyncReady, packageSyncEnabled]);

  const statusOptions = sortStatusOptionsForDisplay(
    dropdownOptions.filter(opt => opt.type === "status" && opt.isActive),
  );
  const pickupLocationOptions = dropdownOptions.filter(opt => opt.type === "pickup_location" && opt.isActive);

  const bulkUpdateMutation = useMutation({
    mutationFn: async ({ itemIds, updates }: { itemIds: string[]; updates: Partial<Item> }) => {
      await Promise.all(itemIds.map(itemId =>
        apiRequest("PATCH", `/api/items/${itemId}`, updates)
      ));
      return itemIds.length;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/projects", id, "items"] });
      queryClient.invalidateQueries({ queryKey: ["/api/projects", id] });
      queryClient.invalidateQueries({ queryKey: ["/api/projects"] });
    },
    onError: () => {
      toast({
        title: "Error",
        description: "Failed to update items",
        variant: "destructive",
      });
    },
  });

  const renameGroupMutation = useMutation({
    mutationFn: async ({ field, oldValue, newValue }: { field: "system" | "location"; oldValue: string; newValue: string }) => {
      const res = await apiRequest("PATCH", `/api/projects/${id}/rename-group`, { field, oldValue, newValue });
      return res.json();
    },
    onSuccess: (_data, variables) => {
      queryClient.invalidateQueries({ queryKey: ["/api/projects", id, "items"] });
      queryClient.invalidateQueries({ queryKey: ["/api/projects", id] });
      queryClient.invalidateQueries({ queryKey: ["/api/projects"] });
      setRenamingGroup(null);
      setRenameValue("");
      toast({
        title: "Renamed",
        description: `${variables.field === "system" ? "System" : "Location"} renamed to "${variables.newValue}"`,
      });
    },
    onError: () => {
      toast({
        title: "Error",
        description: "Failed to rename group",
        variant: "destructive",
      });
    },
  });

  const startRename = (field: "system" | "location", oldValue: string) => {
    setRenamingGroup({ field, oldValue });
    setRenameValue(oldValue === "General" || oldValue === "Uncategorized" ? "" : oldValue);
  };

  const submitRename = () => {
    if (!renamingGroup || !renameValue.trim()) return;
    if (renameValue.trim() === renamingGroup.oldValue) {
      setRenamingGroup(null);
      return;
    }
    renameGroupMutation.mutate({
      field: renamingGroup.field,
      oldValue: renamingGroup.oldValue,
      newValue: renameValue.trim(),
    });
  };

  const toTitleCase = (str: string) => {
    return str.toLowerCase().replace(/\b\w/g, (char) => char.toUpperCase());
  };

  // PRO-303 option F: dropped rows (qty 0, never ordered) are hidden like
  // placeholder rows, so search and status filters never show them.
  const { visible: projectItems, droppedCount: droppedHiddenCount } = visibleProjectItems(items || []);
  const droppedRowsNote = droppedHiddenCount > 0 ? (
    <p className="text-xs text-muted-foreground" data-testid="text-dropped-rows-hidden">
      {droppedHiddenCount} dropped rows hidden (qty 0, never ordered)
    </p>
  ) : null;

  const rooms = projectRooms(projectItems);
  const room = rooms.some(r => r.name === selectedRoom) ? selectedRoom : null;
  const roomItems = room === null ? projectItems : projectItems.filter(item => roomName(item) === room);
  const filteredItems = roomItems.filter((item) => {
    const searchLower = searchQuery.toLowerCase();
    const statusVal = item.lastUpdatedStatus1?.toLowerCase() || "";
    const statusMatches = statusVal === searchLower || statusVal.startsWith(searchLower + " ") || statusVal.startsWith(searchLower + "/");
    const matchesSearch = (
      item.itemName?.toLowerCase().includes(searchLower) ||
      item.system?.toLowerCase().includes(searchLower) ||
      item.modelPartSku?.toLowerCase().includes(searchLower) ||
      item.brand?.toLowerCase().includes(searchLower) ||
      roomName(item).toLowerCase().includes(searchLower) ||
      item.vendor?.toLowerCase().includes(searchLower) ||
      statusMatches ||
      item.pickupLocation1?.toLowerCase().includes(searchLower)
    );
    if (!matchesSearch) return false;
    if (statusFilter && statusVal !== statusFilter.toLocaleLowerCase()) return false;

    if (activeFilter === "not-ready") {
      return item.inBinReady !== "Yes" && item.inBinReady !== "N/A" && item.installed !== "Yes";
    }
    if (activeFilter === "ready") {
      return item.inBinReady === "Yes";
    }
    if (activeFilter === "installed") {
      return item.installed === "Yes";
    }
    return true;
  });

  // Keep the phone list stationary when entering Edit. The selection
  // control shares the floating count slot instead of inserting a new row.
  const selectedInView = isEditMode ? filteredItems.filter(item => selectedItems.has(item.id)).length : 0;
  const selectAllItems = isEditMode && itemView === "system" && filteredItems.length > 0 && (
    <label className="flex cursor-pointer items-center gap-2 px-1 max-md:min-h-9">
      <Checkbox
        checked={selectedInView === filteredItems.length}
        onCheckedChange={checked => {
          setSelectedItems(prev => {
            const next = new Set(prev);
            filteredItems.forEach(item => checked ? next.add(item.id) : next.delete(item.id));
            return next;
          });
        }}
        density={phone ? "compact" : "standard"} className="relative max-md:after:absolute max-md:after:-inset-3"
        aria-label="Select all filtered items"
        data-testid="checkbox-select-all-items"
      />
      {isMobile ? (
        <span className="text-xs font-medium">All</span>
      ) : (
        <span className="text-sm text-muted-foreground">Select all ({selectedInView} of {filteredItems.length} selected)</span>
      )}
    </label>
  );

  const deviceSummaries = filterDeviceSummaries(
    aggregateDeviceSummaries(roomItems),
    searchQuery,
    activeFilter,
    statusFilter,
  );
  const hasVisibleItems = itemView === "devices"
    ? deviceSummaries.length > 0
    : filteredItems.length > 0;

  // Group items first by location, then by system within each location
  const groupedByLocationAndSystem = filteredItems.reduce((acc, item) => {
    const location = item.location || "General";
    const system = item.system || "Uncategorized";
    if (!acc[location]) acc[location] = {};
    if (!acc[location][system]) acc[location][system] = [];
    acc[location][system].push(item);
    return acc;
  }, {} as Record<string, Record<string, Item[]>>);

  // Sort locations alphabetically, with "General" at the end
  const sortedLocations = Object.keys(groupedByLocationAndSystem).sort((a, b) => {
    if (a === "General") return 1;
    if (b === "General") return -1;
    return a.localeCompare(b);
  });

  const systemOrder = ["Network", "Audio & Video", "Security", "Lighting", "Returns", "Sundries", "Uncategorized"];

  // Expansion belongs to the project, so narrowing a room never collapses its siblings.
  const allGroupKeys = Array.from(new Set(projectItems.map(item => roomName(item) + "|" + (item.system || "Uncategorized"))));

  const toggleGroup = (group: string) => {
    const newExpanded = new Set(expandedGroups);
    if (newExpanded.has(group)) {
      newExpanded.delete(group);
    } else {
      newExpanded.add(group);
    }
    setExpandedGroups(newExpanded);
  };

  const expandAll = () => {
    setExpandedGroups(new Set(allGroupKeys));
  };

  const collapseAll = () => {
    setExpandedGroups(new Set());
  };

  const [hasInitiallyExpanded, setHasInitiallyExpanded] = useState(false);
  if (!hasInitiallyExpanded && allGroupKeys.length > 0) {
    setExpandedGroups(new Set(allGroupKeys));
    setHasInitiallyExpanded(true);
  }

  if (projectError) return <LoadError label="this project" error={projectError} retry={() => void retryProject()} />;
  if (projectLoading) {
    return (
      <div className="flex-1 overflow-auto p-6">
        <div className="max-w-7xl mx-auto space-y-6">
          <Skeleton className="h-8 w-64" />
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-4 xl:grid-cols-6">
            {[1, 2, 3, 4, 5, 6].map((i) => (
              <Skeleton key={i} className="h-24" />
            ))}
          </div>
          <Skeleton className="h-96" />
        </div>
      </div>
    );
  }

  if (!project) {
    return (
      <div className="flex-1 flex items-center justify-center">
        <div className="text-center space-y-4">
          <Package className="h-12 w-12 text-muted-foreground mx-auto" />
          <h2 className="text-xl font-semibold">Project not found</h2>
          <Link href="/">
            <Button>Back to Dashboard</Button>
          </Link>
        </div>
      </div>
    );
  }

  const stats = [
    { label: "Total", value: roomItems.length, filter: "total" },
    { label: "Unstaged", value: roomItems.filter(item => item.inBinReady !== "Yes" && item.inBinReady !== "N/A" && item.installed !== "Yes").length, filter: "not-ready" },
    { label: "Staged", value: roomItems.filter(item => item.inBinReady === "Yes").length, filter: "ready" },
    { label: "Installed", value: roomItems.filter(item => item.installed === "Yes").length, filter: "installed" },
  ];

  const editScope = () => {
    setScopeText(project.scopeOfWork || "");
    setEditingScope(true);
  };
  const scopeBody = (
    <div className="pb-3 pt-1">
        {canEdit && editingScope ? (
          <div className="space-y-2">
            <Textarea
              value={scopeText}
              onChange={(e) => setScopeText(e.target.value)}
              placeholder="Enter scope of work details..."
              rows={5}
              aria-label="Scope of work"
              data-testid="input-scope-of-work"
            />
            <div className="flex flex-wrap gap-2 justify-end">
              <Button
                variant="outline"
                size="sm"
                onClick={() => formatScopeMutation.mutate(scopeText)}
                disabled={featureSettingsLoading || !aiScopeFormattingEnabled || !scopeText.trim() || formatScopeMutation.isPending}
                title={aiScopeFormattingEnabled ? "Clean up spacing, headings and bullets without changing wording" : "AI scope formatting is disabled in Settings"}
                data-testid="button-format-scope"
              >
                {formatScopeMutation.isPending ? (
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                ) : (
                  <Sparkles className="mr-2 h-4 w-4" />
                )}
                {formatScopeMutation.isPending ? "Formatting…" : "Auto Format"}
              </Button>
              {!aiScopeFormattingEnabled && !featureSettingsLoading && (
                <span className="self-center text-xs text-muted-foreground">
                  AI scope formatting is disabled in Settings.
                </span>
              )}
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  setEditingScope(false);
                  setScopeText(project?.scopeOfWork || "");
                }}
                data-testid="button-cancel-scope"
              >
                Cancel
              </Button>
              <Button
                size="sm"
                onClick={() => {
                  updateProjectMutation.mutate({ scopeOfWork: scopeText || null } as Partial<Project>);
                  setEditingScope(false);
                }}
                disabled={updateProjectMutation.isPending}
                data-testid="button-save-scope"
              >
                Save
              </Button>
            </div>
          </div>
        ) : (
          <div
            className="min-h-10"
            data-testid="text-scope-of-work"
          >
            {project?.scopeOfWork ? (
              <FormattedScope value={project.scopeOfWork} />
            ) : (
              <p className="text-sm text-muted-foreground italic">No scope of work yet.</p>
            )}

          </div>
        )}
    </div>
  );
  // Photos uses the CRM job UUID. A legacy URL, project slug or customer is never a substitute.
  const link = jobLink.data;
  const verified = jobLink.isSuccess && !jobLink.isFetching && link?.module === "projects"
    && link.recordId === id && project.id === id;
  const photoJob = verified && link.job?.id === link.coreProjectId && z.string().uuid().safeParse(link.coreProjectId).success
    ? link.coreProjectId : null;
  const materialTools = (
    <div className="ml-auto flex shrink-0 items-center justify-end gap-1">
      <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button

          variant="ghost"
          size="sm"
          iconOnly="always" tone="muted" className="relative"
          title="Filter item view"
          aria-label="Filter item view"
          data-testid="button-item-view-filter"
        >
          <Filter className="h-4 w-4" />
          {(statusFilter || activeFilter || itemView === "devices") && (
            <span className="absolute right-1 top-1 h-1.5 w-1.5 rounded-full bg-primary" />
          )}

        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuLabel>View</DropdownMenuLabel>
        <DropdownMenuRadioGroup value={itemView} onValueChange={v => changeItemView(v === "devices" ? "devices" : "system")}>
          <DropdownMenuRadioItem value="system" data-testid="menu-item-view-system">Room / System</DropdownMenuRadioItem>
          <DropdownMenuRadioItem value="devices" data-testid="menu-item-view-devices">All Devices</DropdownMenuRadioItem>
        </DropdownMenuRadioGroup>
        <DropdownMenuSeparator />
        <DropdownMenuLabel>Materials</DropdownMenuLabel>
        <DropdownMenuRadioGroup value={activeFilter ?? "total"} onValueChange={v => { setActiveFilter(v === "total" ? null : v); expandAll(); }}>
          {stats.map(stat => (
            <DropdownMenuRadioItem key={stat.filter} value={stat.filter} data-testid={`button-filter-${stat.filter}`}>
              {stat.label === "Total" ? "All items" : stat.label}
              <span className="ml-auto text-label tabular-nums text-ink-muted" data-testid={`text-stat-${stat.label.toLowerCase()}`}>{stat.value}</span>
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
        <DropdownMenuSeparator />
        <DropdownMenuLabel>Status</DropdownMenuLabel>
        <DropdownMenuRadioGroup value={statusFilter ?? ""} onValueChange={value => { setStatusFilter(value || null); expandAll(); }}>
          <DropdownMenuRadioItem value="" data-testid="menu-status-all">All statuses</DropdownMenuRadioItem>
          {statusOptions.map(option => (
            <DropdownMenuRadioItem key={option.id} value={option.value}
              data-testid={`menu-status-${option.value.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`}>
              {equipmentStatusLabel(option.value)}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
    {canEdit && packageSyncEnabled && (
      <Button

        variant="ghost"
        size="sm"
        tone="muted" iconOnly="always" aria-label="Sync packages"
        onClick={() => syncPackagesMutation.mutate()}
        disabled={!packageSyncReady || !packageSyncEnabled || syncPackagesMutation.isPending}
        title={
          featureSettingsLoading
            ? "Checking Package Tracker sync setting"
            : packageSyncReady && packageSyncEnabled
              ? "Sync with Package Tracker"
              : "Package sync is disabled in Settings"
        }
        data-testid="button-sync-packages"
      >
        <RefreshCw className={`h-4 w-4 ${syncPackagesMutation.isPending ? "animate-spin" : ""}`} />
        <span className="sr-only">{syncPackagesMutation.isPending ? "Syncing" : "Sync"}</span>
      </Button>
    )}
    {itemView === "system" && (
      <Button

        variant="ghost"
        size="sm"
        iconOnly="always" tone="muted"
        onClick={() => expandedGroups.size >= allGroupKeys.length ? collapseAll() : expandAll()}
        aria-label={expandedGroups.size >= allGroupKeys.length ? "Collapse all" : "Expand all"} data-testid="button-toggle-expand"
      >
        <ChevronsUpDown className="h-4 w-4" />

      </Button>
    )}
    {canEdit && itemView === "system" && (
      <Button

        variant="ghost"
        size="sm"
        iconOnly="always" tone="brand"
        onClick={() => setIsCreatingItem(true)}
        aria-label="Add item" data-testid="button-add-item"
      >
        <Plus className="text-brand" />

      </Button>
    )}
    <DropdownMenu onOpenChange={setProjectMenuOpen}>
      <DropdownMenuTrigger asChild>
        <Button  variant="ghost" size="sm" iconOnly="always" tone="muted" aria-label="More actions" data-testid="button-project-menu">
          <MoreHorizontal className="h-4 w-4" />

        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {canEdit && (
          <>
            {project.status !== "Complete" ? (
              <DropdownMenuItem onClick={markComplete} data-testid="menu-mark-complete">
                <Check className="h-4 w-4 mr-2" />
                Mark Complete
              </DropdownMenuItem>
            ) : (
              <DropdownMenuItem onClick={markActive} data-testid="menu-mark-active">
                <Check className="h-4 w-4 mr-2" />
                Mark Active
              </DropdownMenuItem>
            )}
            <DropdownMenuSeparator />
          </>
        )}
        <DropdownMenuItem
          onClick={exportToCSV}
          disabled={featureSettingsLoading || !exportsEnabled}
          title={exportsEnabled ? "Export project items as CSV" : "Exports are disabled in Settings"}
          data-testid="menu-export-csv"
        >
          <FileDown className="h-4 w-4 mr-2" />
          {exportsEnabled ? "Export to CSV" : "Export · Off in Settings"}
        </DropdownMenuItem>
        {canEdit && (
          <>
            <DropdownMenuItem
              onClick={() => syncCalendarMutation.mutate()}
              disabled={featureSettingsLoading || !calendarSyncEnabled || syncCalendarMutation.isPending}
              title={calendarSyncEnabled ? "Get client info from Google Calendar" : "Calendar sync is disabled in Settings"}
              data-testid="menu-sync-calendar"
            >
              <CalendarSearch className="h-4 w-4 mr-2" />
              {syncCalendarMutation.isPending ? "Checking Calendar..." : calendarSyncEnabled ? "Get Client Info from Calendar" : "Calendar sync · Off in Settings"}
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              onClick={() => duplicateProjectMutation.mutate()}
              disabled={duplicateProjectMutation.isPending}
              data-testid="menu-duplicate"
            >
              <Copy className="h-4 w-4 mr-2" />
              Duplicate Project
            </DropdownMenuItem>
            <DropdownMenuItem onClick={archiveProject} data-testid="menu-archive">
              <Archive className="h-4 w-4 mr-2" />
              Archive Project
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              tone="destructive"
              data-testid="menu-delete"
              onClick={() => {
                if (confirm("Are you sure you want to delete this project? This cannot be undone.")) {
                  deleteProjectMutation.mutate();
                }
              }}
            >
              <Trash2 className="h-4 w-4 mr-2" />
              Delete Project
            </DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );

  return (
      <div className="flex-1 overflow-x-clip">
        {/* Phones: the shell keeps the last section clear of the bar and this page's accessory (index.css, D-51). */}
        <div className={`px-4 pt-2 pb-4 md:px-6 md:pt-4 max-w-screen-2xl mx-auto space-y-2 md:space-y-3 min-w-0 ${
          isEditMode && itemView === "system" && bulkMenuOpen ? "md:pb-32" : "md:pb-20"
        }`} data-testid="project-detail-content">
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
        <header className="min-w-0 max-md:w-full md:grow" data-testid="project-header">
          <div className="flex items-start gap-1.5">
            {canEdit && editingName ? (
              <LayoutRow wrap={false}>
                <Input
                  value={nameText}
                  onChange={(e) => setNameText(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      const trimmed = nameText.trim();
                      if (trimmed && trimmed !== project.name) {
                        updateProjectMutation.mutate({ name: trimmed });
                      }
                      setEditingName(false);
                    } else if (e.key === "Escape") {
                      setEditingName(false);
                    }
                  }}
                  autoFocus
                  density="compact" className="max-w-md"
                  aria-label="Project name"
                  data-testid="input-project-name"
                />
                <Button
                  variant="ghost"
                  size="icon"
                  onClick={() => {
                    const trimmed = nameText.trim();
                    if (trimmed && trimmed !== project.name) {
                      updateProjectMutation.mutate({ name: trimmed });
                    }
                    setEditingName(false);
                  }}
                  aria-label="Save project name"
                  data-testid="button-save-project-name"
                >
                  <Check className="h-4 w-4" />
                </Button>
                <Button
                  variant="ghost"
                  size="icon"
                  onClick={() => setEditingName(false)}
                  aria-label="Cancel renaming project"
                  data-testid="button-cancel-project-name"
                >
                  <X className="h-4 w-4" />
                </Button>
              </LayoutRow>
            ) : (
              <>
                <h2 className="min-w-0 pt-1 text-[17px] md:pt-0.5 md:text-xl font-semibold leading-snug tracking-tight break-words" data-testid="text-project-name">
                  {project.name}
                </h2>
                {canEdit && (
                  <Button
                    variant="ghost"
                    size="sm"
                    iconOnly="always" tone="muted"
                    onClick={() => {
                      setNameText(project.name);
                      setEditingName(true);
                    }}
                    aria-label="Edit project name"
                    data-testid="button-edit-project-name"
                  >
                    <EditIcon />
                  </Button>
                )}
                <StatusBadge
                  className="mt-1.5 shrink-0 max-md:ml-auto"
                  tone={project.status === "Complete" ? "ok" : project.status === "On Hold" ? "warn" : project.status === "Archived" ? "neutral" : "info"}
                >
                  {project.status}
                </StatusBadge>
              </>
            )}
          </div>
          <ProjectContactDetails key={project.id} project={project} />
        </header>
        <ProjectShortcuts key={project.id} project={project} canSeePhotos={canSeePhotos} photoJob={photoJob}
          photoUnavailable={jobLink.isFetching ? "Checking job…" : verified && !link.coreProjectId ? "No CRM job linked" : "Couldn’t verify job"}
          onScope={() => setScopeOpen(true)} />
        </div>
        <Dialog open={scopeOpen} onOpenChange={setScopeOpen}>
          <DialogContent className="flex flex-col overflow-hidden">
            <DialogHeader>
              <DialogTitle>Scope of Work</DialogTitle>
              <DialogDescription className="break-words">{project.name}</DialogDescription>
              {canEdit && !editingScope && (
                <Button variant="outline" size="sm" className="self-start" onClick={editScope}>
                  <EditIcon /> {project.scopeOfWork ? "Edit scope" : "Add scope"}
                </Button>
              )}
            </DialogHeader>
            <div className="min-h-0 overflow-y-auto overscroll-contain [overflow-wrap:anywhere]">{scopeBody}</div>
          </DialogContent>
        </Dialog>
        <BenchTests materialsId={project.id} />
        <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 border-y border-line py-1">
          {!itemsLoading && !itemError && projectItems.length > 0 && (
            <div className="min-w-0 max-md:w-full">
              <ProjectLabor items={projectItems} allowance={project.allowanceLabor} planned={plannedLabor} onChange={setPlannedLabor} />
            </div>
          )}
          {features?.inventory_app && !itemsLoading && <JobInventoryLink projectId={project.id} revision={itemsRevision} />}
          {photoJob && auth?.user?.access.rackbuilder && auth.user.access.rackbuilder !== "none" && (
            <Button asChild variant="link" size="sm" inset="compact">
              <Link href={`~/rack-builder/jobs/${photoJob}`} data-testid="link-rack-layout">
                <Server aria-hidden /> Rack Layout
              </Link>
            </Button>
          )}
          {materialTools}
        </div>
        <div ref={materials} className="flex min-w-0 flex-col gap-2 md:flex-row md:gap-4">
          <ProjectRooms rooms={rooms} selected={room} onChange={value => {
            setSelectedRoom(value);
            const state = window.history.state;
            if (state == null || (typeof state === "object" && !Array.isArray(state))) {
              window.history.replaceState({ ...state, projectRoom: value === null ? null : { id, name: value } }, "");
            }
            setSelectedItems(new Set());
            expandAll();
            if (materials.current && materials.current.getBoundingClientRect().top < 0)
              materials.current.scrollIntoView({ block: "start", behavior: "instant" });
          }} />
          <div className="min-w-0 flex-1 space-y-2">
          {(activeFilter || statusFilter || itemView === "devices") && (
            <div className="flex flex-wrap items-center gap-2 text-small text-ink-muted">
              {[itemView === "devices" && "All Devices", stats.find(s => s.filter === activeFilter)?.label, statusFilter && equipmentStatusLabel(statusFilter)].filter(Boolean).join(" · ")}
              <Button variant="ghost" size="sm" onClick={() => { setActiveFilter(null); setStatusFilter(null); changeItemView("system"); expandAll(); }}>Clear filters</Button>
            </div>
          )}
          {itemError ? <LoadError label="project items" error={itemError} retry={() => void retryItems()} /> : itemsLoading ? (
            <div className="space-y-4">
              {[1, 2, 3].map((i) => (
                <Skeleton key={i} className="h-48" />
              ))}
            </div>
          ) : !hasVisibleItems ? (
            <Card>
              <CardContent className="flex flex-col items-center justify-center py-6 text-center">
                <Package className="h-4 w-4 text-muted-foreground mb-2" />
                <h3 className="text-sm font-semibold mb-1">No items found</h3>
                {(canEdit || searchQuery) && (
                  <p className="text-sm text-muted-foreground mb-3">
                    {searchQuery
                      ? "Try adjusting your search"
                      : "Add materials to start tracking this project"}
                  </p>
                )}
                {canEdit && !searchQuery && itemView === "system" && (
                  <Button onClick={() => setIsCreatingItem(true)} data-testid="button-add-first-item">
                    <Plus className="h-4 w-4 mr-2" />
                    Add Item
                  </Button>
                )}
                {droppedRowsNote && <div className="mt-4">{droppedRowsNote}</div>}
              </CardContent>
            </Card>
          ) : (
            <div className="space-y-3">
              {itemView === "system" && <MaterialsPath />}
              {!isMobile && selectAllItems}
              {itemView === "devices" ? (
                <DeviceSummaryList summaries={deviceSummaries} />
              ) : sortedLocations.map((location) => {
                const systemsInLocation = Object.keys(groupedByLocationAndSystem[location]).sort((a, b) => {
                  const aIndex = systemOrder.indexOf(a);
                  const bIndex = systemOrder.indexOf(b);
                  if (aIndex === -1 && bIndex === -1) return a.localeCompare(b);
                  if (aIndex === -1) return 1;
                  if (bIndex === -1) return -1;
                  return aIndex - bIndex;
                });

                const locationItemCount = systemsInLocation.reduce((sum, sys) =>
                  sum + groupedByLocationAndSystem[location][sys].length, 0);

                return (
                  <div key={location} data-material-room={location} className="space-y-1">
                    {/* Location header */}
                    <div className="flex items-center gap-2 px-1 min-h-8">
                      {isEditMode && (
                        <Checkbox
                          checked={(() => {
                            const locationItemIds = systemsInLocation.flatMap(sys =>
                              groupedByLocationAndSystem[location][sys].map(i => i.id));
                            return locationItemIds.length > 0 && locationItemIds.every(id => selectedItems.has(id));
                          })()}
                          onCheckedChange={() => {
                            const locationItemIds = systemsInLocation.flatMap(sys =>
                              groupedByLocationAndSystem[location][sys].map(i => i.id));
                            const allSelected = locationItemIds.every(id => selectedItems.has(id));
                            const newSelected = new Set(selectedItems);
                            locationItemIds.forEach(id => {
                              if (allSelected) newSelected.delete(id);
                              else newSelected.add(id);
                            });
                            setSelectedItems(newSelected);
                          }}
                          density={phone ? "compact" : "standard"} className="relative max-md:after:absolute max-md:after:-inset-3"
                          aria-label={`Select all items in ${location}`}
                          data-testid={`checkbox-location-${location.toLowerCase().replace(/\s+/g, '-')}`}
                        />
                      )}
                      {isEditMode && renamingGroup?.field === "location" && renamingGroup.oldValue === location ? (
                        <div className="flex min-w-0 flex-1 items-center gap-2">
                          <Input
                            value={renameValue}
                            onChange={(e) => setRenameValue(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === "Enter") submitRename();
                              if (e.key === "Escape") setRenamingGroup(null);
                            }}
                            className="min-w-0 flex-1 md:max-w-48"
                            autoFocus
                            placeholder="Location name"
                            aria-label="Location name"
                            data-testid="input-rename-location"
                          />
                          <Button size="icon" variant="ghost" onClick={submitRename} disabled={renameGroupMutation.isPending} aria-label="Save location name" data-testid="button-rename-location-confirm">
                            <Check className="h-4 w-4" />
                          </Button>
                          <Button size="icon" variant="ghost" onClick={() => setRenamingGroup(null)} aria-label="Cancel location name change" data-testid="button-rename-location-cancel">
                            <X className="h-4 w-4" />
                          </Button>
                        </div>
                      ) : (
                        <>
                          <h3 className="min-w-0 text-base font-semibold text-foreground [overflow-wrap:anywhere]" data-testid={`header-location-${location.toLowerCase().replace(/\s+/g, '-')}`}>
                            {location}
                          </h3>
                          {isEditMode && (
                            <Button
                              size="icon"
                              variant="ghost"
                              tone="muted" className="max-md:order-last"
                              onClick={() => startRename("location", location)}
                              aria-label={`Rename location ${location}`}
                              data-testid={`button-rename-location-${location.toLowerCase().replace(/\s+/g, '-')}`}
                            >
                              <EditIcon />
                            </Button>
                          )}
                        </>
                      )}
                      <span className={`shrink-0 text-xs tabular-nums text-muted-foreground ${renamingGroup?.field === "location" && renamingGroup.oldValue === location ? "max-md:hidden" : ""}`}>
                        {locationItemCount} {locationItemCount === 1 ? "item" : "items"}
                      </span>
                      <div className="ml-auto"><LaborLine items={Object.values(groupedByLocationAndSystem[location]).flat()} planned={plannedLabor} /></div>
                    </div>
                    {/* Systems within this location */}
                    <div className="overflow-hidden rounded-surface border border-line bg-surface divide-y divide-line">
                      {systemsInLocation.map((system) => {
                        const groupKey = `${location}|${system}`;
                        const items = groupedByLocationAndSystem[location][system];

                        return (
                          <Collapsible
                            key={groupKey}
                            data-material-system={toTitleCase(system)}
                            open={expandedGroups.has(groupKey)}
                            onOpenChange={() => toggleGroup(groupKey)}
                          >
                            <div>
                                <div className="flex min-w-0 items-center gap-2 bg-muted/40 px-3 py-1" data-testid={`header-system-${system.toLowerCase().replace(/\s+/g, '-')}`}>
                                  <div className="flex min-w-0 flex-1 items-center gap-2">
                                    <CollapsibleTrigger asChild>
                                      <Button surface="cell" aria-label={toTitleCase(system)} className="flex min-w-0 items-center gap-2">
                                      {expandedGroups.has(groupKey) ? (
                                        <ChevronDown className="h-4 w-4 text-muted-foreground" />
                                      ) : (
                                        <ChevronRight className="h-4 w-4 text-muted-foreground" />
                                      )}
                                      <span className="min-w-0 text-small font-semibold [overflow-wrap:anywhere]">{toTitleCase(system)}</span>
                                      </Button>
                                    </CollapsibleTrigger>
                                      {isEditMode && renamingGroup?.field === "system" && renamingGroup.oldValue === system ? (
                                        <div className="flex min-w-0 flex-1 items-center gap-2" onClick={(e) => e.stopPropagation()}>
                                          <Input
                                            value={renameValue}
                                            onChange={(e) => setRenameValue(e.target.value)}
                                            onKeyDown={(e) => {
                                              if (e.key === "Enter") submitRename();
                                              if (e.key === "Escape") setRenamingGroup(null);
                                            }}
                                            className="min-w-0 flex-1 md:max-w-40"
                                            autoFocus
                                            placeholder="System name"
                                            aria-label="System name"
                                            data-testid="input-rename-system"
                                          />
                                          <Button size="icon" variant="ghost" onClick={(e) => { e.stopPropagation(); submitRename(); }} disabled={renameGroupMutation.isPending} aria-label="Save system name" data-testid="button-rename-system-confirm">
                                            <Check className="size-4" />
                                          </Button>
                                          <Button size="icon" variant="ghost" onClick={(e) => { e.stopPropagation(); setRenamingGroup(null); }} aria-label="Cancel system name change" data-testid="button-rename-system-cancel">
                                            <X className="size-4" />
                                          </Button>
                                        </div>
                                      ) : (
                                        <>

                                          {isEditMode && (
                                            <Button
                                              size="icon"
                                              variant="ghost"
                                              tone="muted"
                                              onClick={(e) => { e.stopPropagation(); startRename("system", system); }}
                                              aria-label={`Rename system ${system}`}
                                              data-testid={`button-rename-system-${system.toLowerCase().replace(/\s+/g, '-')}`}
                                            >
                                              <EditIcon />
                                            </Button>
                                          )}
                                        </>
                                      )}
                                      <span className={`shrink-0 text-xs tabular-nums text-muted-foreground ${renamingGroup?.field === "system" && renamingGroup.oldValue === system ? "max-md:hidden" : ""}`}>
                                        {items.length} {items.length === 1 ? "item" : "items"}
                                      </span>
                                  </div>
                                  <LaborLine items={items} planned={plannedLabor} />
                                </div>
                              <CollapsibleContent className="border-t border-line">
                                  <MaterialsTable
                                    planned={plannedLabor}
                                    items={items}
                                    onItemClick={(itemId, readOnly = false) => { setReadOnlyItem(readOnly); setSelectedItemId(itemId); }}
                                    projectId={id!}
                                    canEdit={canEdit}
                                    isEditMode={isEditMode}
                                    selectedItems={selectedItems}
                                    onToggleSelect={toggleSelect}
                                    onBatchSelect={batchSelect}
                                    packageMatches={packageMatchMap}
                                  />
                              </CollapsibleContent>
                            </div>
                          </Collapsible>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
              {droppedRowsNote}
            </div>
          )}
          </div>
        </div>

      </div>

      <ItemDrawer
        itemId={selectedItemId}
        projectId={id!}
        packageTrackingNumber={selectedItemId ? packageMatchMap.get(selectedItemId)?.trackingNumber : undefined}
        onClose={() => setSelectedItemId(null)}
        readOnly={!canEdit || readOnlyItem}
      />
      {canEdit && isCreatingItem && (
        <ItemDrawer
          itemId={null}
          projectId={id!}
          onClose={() => setIsCreatingItem(false)}
          mode="create"
        />
      )}

      {/* Floating action bar for edit mode */}
      {isEditMode && itemView === "system" && createPortal(
        <div data-floating-bar="" className="fixed -translate-x-1/2 z-[9999] flex flex-col items-center gap-2 bottom-[var(--shell-accessory-bottom)] project-toolbar">
          {/* Keep the closed tray outside the main bar’s hit area. */}
          <div id="project-bulk-actions" inert={!bulkMenuOpen} className={`project-bulk-actions absolute bottom-full left-1/2 mb-2 flex w-max -translate-x-1/2 items-center gap-1.5 rounded-full bg-card px-1 shadow-lg ring-2 ring-card max-[430px]:[&_svg]:hidden ${bulkMenuOpen ? "opacity-100" : "opacity-0 pointer-events-none"}`}>
            {/* Bulk Staged dropdown */}
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  variant="outline"
                  size="sm"
                  inset="compact"
                  disabled={selectedItems.size === 0 || bulkUpdateMutation.isPending}
                  data-testid="button-bulk-ready-mobile"
                >
                  <CheckCircle2 className="h-3.5 w-3.5 mr-1 shrink-0" />
                  Staged
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="center" side="top" collisionPadding={16}>
                <DropdownMenuItem
                  onClick={() => bulkUpdateMutation.mutate({
                    itemIds: Array.from(selectedItems),
                    updates: { inBinReady: "Yes" }
                  })}
                  data-testid="menu-bulk-ready-yes-mobile"
                >
                  <CheckCircle2 className="h-4 w-4 mr-2 text-green-500" />
                  Mark Staged
                </DropdownMenuItem>
                <DropdownMenuItem
                  onClick={() => bulkUpdateMutation.mutate({
                    itemIds: Array.from(selectedItems),
                    updates: { inBinReady: "Taken" }
                  })}
                  data-testid="menu-bulk-ready-taken-mobile"
                >
                  <CheckCircle2 className="h-4 w-4 mr-2 text-purple-500" />
                  Taken
                </DropdownMenuItem>
                <DropdownMenuItem
                  onClick={() => bulkUpdateMutation.mutate({
                    itemIds: Array.from(selectedItems),
                    updates: { inBinReady: "No" }
                  })}
                  data-testid="menu-bulk-ready-no-mobile"
                >
                  <XCircle className="h-4 w-4 mr-2 text-red-500" />
                  Unstaged
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
            {/* Bulk Status dropdown */}
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  variant="outline"
                  size="sm"
                  inset="compact"
                  disabled={selectedItems.size === 0 || bulkUpdateMutation.isPending}
                  data-testid="button-bulk-status-mobile"
                >
                  <ClipboardList className="h-3.5 w-3.5 mr-1 shrink-0" />
                  Status
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="center" side="top" collisionPadding={16}>
                {statusOptions.map((opt) => (
                  <DropdownMenuItem
                    key={opt.id}
                    onClick={() => bulkUpdateMutation.mutate({
                      itemIds: Array.from(selectedItems),
                      updates: { lastUpdatedStatus1: opt.value }
                    })}
                    data-testid={`menu-bulk-status-${opt.value}-mobile`}
                  >
                    {equipmentStatusLabel(opt.value)}
                  </DropdownMenuItem>
                ))}
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  onClick={() => bulkUpdateMutation.mutate({
                    itemIds: Array.from(selectedItems),
                    updates: { lastUpdatedStatus1: "" }
                  })}
                  tone="muted"
                  data-testid="menu-bulk-status-clear-mobile"
                >
                  Clear
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
            {/* Bulk Pickup Location dropdown */}
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  variant="outline"
                  size="sm"
                  inset="compact"
                  disabled={selectedItems.size === 0 || bulkUpdateMutation.isPending}
                  data-testid="button-bulk-pickup-mobile"
                >
                  <MapPin className="h-3.5 w-3.5 mr-1 shrink-0" />
                  Pickup
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="center" side="top" collisionPadding={16}>
                {pickupLocationOptions.map((opt) => (
                  <DropdownMenuItem
                    key={opt.id}
                    onClick={() => bulkUpdateMutation.mutate({
                      itemIds: Array.from(selectedItems),
                      updates: { pickupLocation1: opt.value }
                    })}
                    data-testid={`menu-bulk-pickup-${opt.value}-mobile`}
                  >
                    {opt.value}
                  </DropdownMenuItem>
                ))}
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  onClick={() => bulkUpdateMutation.mutate({
                    itemIds: Array.from(selectedItems),
                    updates: { pickupLocation1: "" }
                  })}
                  tone="muted"
                  data-testid="menu-bulk-pickup-clear-mobile"
                >
                  Clear
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
            {/* Bulk Installed dropdown */}
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  variant="outline"
                  size="sm"
                  inset="compact"
                  disabled={selectedItems.size === 0 || bulkUpdateMutation.isPending}
                  data-testid="button-bulk-installed-mobile"
                >
                  <Wrench className="h-3.5 w-3.5 mr-1 shrink-0" />
                  Installed
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="center" side="top" collisionPadding={16}>
                <DropdownMenuItem
                  onClick={() => bulkUpdateMutation.mutate({
                    itemIds: Array.from(selectedItems),
                    updates: { installed: "Yes" }
                  })}
                  data-testid="menu-bulk-installed-yes-mobile"
                >
                  <CheckCircle2 className="h-4 w-4 mr-2 text-green-500" />
                  Installed
                </DropdownMenuItem>
                <DropdownMenuItem
                  onClick={() => bulkUpdateMutation.mutate({
                    itemIds: Array.from(selectedItems),
                    updates: { installed: "No" }
                  })}
                  data-testid="menu-bulk-installed-no-mobile"
                >
                  <XCircle className="h-4 w-4 mr-2 text-red-500" />
                  Not Installed
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
          {/* Main floating bar */}
          <div
            className="flex items-center gap-2 px-4 py-2.5 bg-card rounded-full shadow-xl border justify-center max-md:gap-1.5 max-md:px-2 max-md:py-1.5"
            data-testid="floating-action-bar"
          >
            {isMobile && selectAllItems}
            <span className="min-w-6 text-center text-sm font-medium tabular-nums" data-testid="text-selected-count">
              {selectedItems.size}
            </span>
            <div className="h-4 w-px bg-border" />
            <Button
              variant="destructive"
              size="sm"
              onClick={() => setShowDeleteDialog(true)}
              disabled={selectedItems.size === 0 || deleteItemsMutation.isPending}
              aria-label="Delete selected items"
              iconOnly="always" data-testid="button-delete-selected"
            >
              <Trash2 className="h-4 w-4" />
            </Button>
            <Button
              variant={bulkMenuOpen ? "default" : "outline"}
              size="sm"
              aria-expanded={bulkMenuOpen}
              aria-controls="project-bulk-actions"
              onClick={() => setBulkMenuOpen(!bulkMenuOpen)}
              disabled={selectedItems.size === 0}
              data-testid="button-bulk-actions"
            >
              <EditIcon />
              Bulk
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={exitEditMode}
              data-testid="button-cancel-edit-mode"
            >
              Done
            </Button>
          </div>
        </div>,
        document.body
      )}

      {!projectMenuOpen && !isEditMode && !selectedItemId && !isCreatingItem && (
        <PageTools search={
          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-1/2 z-10 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              placeholder="Search"
              aria-label="Search project items"
              enterKeyHint="search"
              onKeyDown={e => { if (e.key === "Enter" && !e.nativeEvent.isComposing) e.currentTarget.blur(); }}
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              leadingIconInset
              data-testid={isMobile ? "input-search-items-mobile" : "input-search-items-desktop"}
            />
          </div>
        } action={canEdit && itemView === "system" && (
          <Button size="sm" onClick={() => changeEditing(true)} aria-label="Edit items" data-testid="button-toggle-edit-mode">
            <EditIcon /> <span>Edit</span>
          </Button>
        )} />
      )}

      {/* Delete confirmation dialog */}
      <AlertDialog open={canEdit && showDeleteDialog} onOpenChange={setShowDeleteDialog}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete {selectedItems.size} item(s)?</AlertDialogTitle>
            <AlertDialogDescription>
              This action cannot be undone. The selected items will be permanently deleted.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              onClick={() => {
                deleteItemsMutation.mutate(Array.from(selectedItems));
                setShowDeleteDialog(false);
              }}
            >
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      </div>
  );
}
