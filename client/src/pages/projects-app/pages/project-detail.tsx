import { ProjectLabor, LaborLine } from "../components/project-labor";
import { NetworkPlanner } from '@/components/network/NetworkPlanner';
import { BenchTests } from '@/pages/proposals/pages/engineering/BenchTests';
import { EditIcon } from "@/components/ds/edit-icon";
import { LoadError } from '@/components/load-error';
import { equipmentStatusLabel } from "@shared/projects/equipment-status";
import { JobLink, useJobLink } from "@/components/job-link";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { z } from "zod";
import { useIsPhone } from "@/components/ds/use-phone";
import { Group } from "@/pages/grouped";
import { useParams, Link, useLocation } from "wouter";
import { useQuery, useMutation } from "@tanstack/react-query";
import { useState, useEffect, useRef, useCallback } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { StatusBadge } from "@/components/ds";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
  DropdownMenuSeparator,
} from "@/components/ui/dropdown-menu";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { 
  ArrowLeft, 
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
import { ProjectDocuments } from "@/pages/projects-app/components/project-documents";
import { ProjectContactDetails } from "@/pages/projects-app/components/project-contact-details";
import { ProjectWifiDetails } from "@/pages/projects-app/components/project-wifi-details";
import { FormattedScope } from "@/pages/projects-app/components/formatted-scope";
import { TechnicianChecklist } from "@/pages/projects-app/components/technician-checklist";
import { apiRequest, queryClient } from "@/pages/projects-app/lib/queryClient";
import { aggregateDeviceSummaries, filterDeviceSummaries } from "@/pages/projects-app/lib/device-summary";
import { sortStatusOptionsForDisplay } from "@/pages/projects-app/lib/dropdown-options";
import { useToast } from "@/hooks/use-toast";
import { projectPaths } from "@/pages/projects-app/lib/project-urls";
import { useIsMobile } from "@/pages/projects-app/hooks/use-mobile";
import { useFeatureSettings } from "@/pages/projects-app/hooks/use-feature-settings";
import { visibleProjectItems } from "@shared/projects/item-visibility";

// Keep each system recognizable when it repeats under different rooms.
function systemTitleColor(system: string) {
  switch (system.trim().toLowerCase()) {
    case "security": return "text-rose-700 dark:text-rose-300";
    case "audio & video": return "text-violet-700 dark:text-violet-300";
    case "network": return "text-blue-700 dark:text-blue-300";
    case "lighting": return "text-amber-800 dark:text-amber-300";
    case "sundries": return "text-teal-700 dark:text-teal-300";
    default: return "text-foreground";
  }
}

/** The scope as one short line for the collapsed row: line breaks and list markers become " · ". */
function scopePreview(scope: string | null | undefined): string {
  return (scope ?? "")
    .split(/\n+/)
    .map((line) => line.replace(/^\s*(?:[-*•]|\d+[.)])\s*/, "").trim())
    .filter(Boolean)
    .join(" · ");
}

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
  const [isEditMode, setIsEditMode] = useState(false);
  const [selectedItems, setSelectedItems] = useState<Set<string>>(new Set());
  const [showDeleteDialog, setShowDeleteDialog] = useState(false);
  const [activeFilter, setActiveFilter] = useState<string | null>(null);
  const [statusFilter, setStatusFilter] = useState<string | null>(null);
  const [plannedLabor, setPlannedLabor] = useState(false);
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
    setIsEditMode(false);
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
    const headers = ["Item Name", "System", "Qty Required", "Qty Ordered", "Cost", "Extended Cost", "Item Status", "Pickup Status", "Installed", "Vendor", "Pickup Location"];
    const csvContent = [
      headers.join(","),
      ...items.map(item => [
        `"${(item.itemName || "").replace(/"/g, '""')}"`,
        `"${item.system || ""}"`,
        item.qtyRequired || 0,
        item.qtyOrdered || 0,
        item.costPerUnit || 0,
        item.extendedCost || 0,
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
    if (packageSyncReady && packageSyncEnabled && id && items && items.length > 0 && hasSynced.current !== id && !syncPackagesMutation.isPending) {
      hasSynced.current = id;
      syncPackagesMutation.mutate();
    }
  }, [id, items?.length, packageSyncReady, packageSyncEnabled]);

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

  const filteredItems = projectItems.filter((item) => {
    const searchLower = searchQuery.toLowerCase();
    const statusVal = item.lastUpdatedStatus1?.toLowerCase() || "";
    const statusMatches = statusVal === searchLower || statusVal.startsWith(searchLower + " ") || statusVal.startsWith(searchLower + "/");
    const matchesSearch = (
      item.itemName?.toLowerCase().includes(searchLower) ||
      item.system?.toLowerCase().includes(searchLower) ||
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
        className="max-md:size-3.5 max-md:after:absolute max-md:after:-inset-3"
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
    aggregateDeviceSummaries(projectItems),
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
  
  // For backwards compatibility, create flat groupedItems for legacy code
  const groupedItems = filteredItems.reduce((acc, item) => {
    const system = item.system || "Uncategorized";
    if (!acc[system]) acc[system] = [];
    acc[system].push(item);
    return acc;
  }, {} as Record<string, Item[]>);

  const sortedGroups = Object.keys(groupedItems).sort((a, b) => {
    const aIndex = systemOrder.indexOf(a);
    const bIndex = systemOrder.indexOf(b);
    if (aIndex === -1 && bIndex === -1) return a.localeCompare(b);
    if (aIndex === -1) return 1;
    if (bIndex === -1) return -1;
    return aIndex - bIndex;
  });
  
  // Create flat list of all groups for expand/collapse: "location|system" format
  const allGroupKeys: string[] = [];
  sortedLocations.forEach(location => {
    const systems = Object.keys(groupedByLocationAndSystem[location]).sort((a, b) => {
      const aIndex = systemOrder.indexOf(a);
      const bIndex = systemOrder.indexOf(b);
      if (aIndex === -1 && bIndex === -1) return a.localeCompare(b);
      if (aIndex === -1) return 1;
      if (bIndex === -1) return -1;
      return aIndex - bIndex;
    });
    systems.forEach(system => {
      allGroupKeys.push(`${location}|${system}`);
    });
  });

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
    { label: "Total", value: project.totalItems, icon: Package, color: "text-primary", filter: "total" },
    { label: "Unstaged", value: project.unaccountedItems, icon: HelpCircle, color: "text-orange-500", filter: "not-ready" },
    { label: "Staged", value: project.readyItems, icon: CheckCircle2, color: "text-green-500", filter: "ready" },
    { label: "Installed", value: project.installedItems, icon: Wrench, color: "text-blue-500", filter: "installed" },
  ];

  const handleFilterClick = (filter: string) => {
    if (activeFilter === filter) {
      setActiveFilter(null);
    } else {
      setActiveFilter(filter);
      expandAll();
    }
  };

  const editScope = () => {
    setScopeText(project.scopeOfWork || "");
    setEditingScope(true);
  };
  const scopeBody = (
    <div className="md:px-4 pb-3 pt-1">
        {editingScope ? (
          <div className="space-y-2">
            <Textarea
              value={scopeText}
              onChange={(e) => setScopeText(e.target.value)}
              placeholder="Enter scope of work details..."
              className="min-h-[120px] text-sm"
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
            className="group min-h-[40px] rounded-md md:cursor-pointer"
            onClick={phone ? undefined : editScope}
            data-testid="text-scope-of-work"
          >
            {project?.scopeOfWork ? (
              <FormattedScope value={project.scopeOfWork} />
            ) : (
              <p className="text-sm text-muted-foreground italic">{phone ? "No scope of work yet." : "Click to add scope of work..."}</p>
            )}
            <EditIcon className="hidden md:block text-muted-foreground opacity-0 group-hover:opacity-100 float-right mt-1" />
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
  return (
      <div className="flex-1 overflow-auto overflow-x-hidden">
        {/* Phones: the shell keeps the last section clear of the bar and this page's accessory (index.css, D-51). */}
        <div className="px-3 pt-2 pb-4 sm:px-6 md:pt-6 md:pb-20 max-w-7xl mx-auto space-y-2.5 md:space-y-4 min-w-0" data-testid="project-detail-content">
        {/* D-51 (Ben: "the scope of work and the contact and all that stuff ... more organized at the top"): a clean
            header (name, status, address with a map link, the linked job), then the job's summary as grouped rows
            (iOS Settings style), then the item counts and the equipment list. Nothing else moved. */}
        <header className="min-w-0 space-y-1" data-testid="project-header">
          <div className="flex items-start gap-1.5">
            <Link href="/">
              <Button variant="ghost" size="icon" className="-ml-2 h-8 w-8 min-h-0 shrink-0" data-testid="button-back">
                <ArrowLeft className="h-4 w-4" />
              </Button>
            </Link>
            {editingName ? (
              <div className="flex items-center gap-2">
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
                  className="text-2xl font-semibold tracking-tight h-auto py-1 max-w-md"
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
                  data-testid="button-save-project-name"
                >
                  <Check className="h-4 w-4" />
                </Button>
                <Button
                  variant="ghost"
                  size="icon"
                  onClick={() => setEditingName(false)}
                  data-testid="button-cancel-project-name"
                >
                  <X className="h-4 w-4" />
                </Button>
              </div>
            ) : (
              <>
                <h1 className="min-w-0 pt-1 text-[17px] md:pt-0.5 md:text-xl font-semibold leading-snug tracking-tight break-words" data-testid="text-project-name">
                  {project.name}
                </h1>
                <Button
                  variant="ghost"
                  size="icon"
                  className="h-8 w-8 min-h-0 shrink-0 text-muted-foreground"
                  onClick={() => {
                    setNameText(project.name);
                    setEditingName(true);
                  }}
                  aria-label="Edit project name"
                  data-testid="button-edit-project-name"
                >
                  <EditIcon />
                </Button>
                <StatusBadge
                  className="ml-auto mt-1.5 shrink-0"
                  tone={project.status === "Complete" ? "ok" : project.status === "On Hold" ? "warn" : project.status === "Archived" ? "neutral" : "info"}
                >
                  {project.status}
                </StatusBadge>
              </>
            )}
          </div>
          <div className="ml-8 min-w-0 space-y-1">
            {project.siteAddress && (
              <a
                href={`https://maps.google.com/?q=${encodeURIComponent(project.siteAddress.replace(/\s*\n\s*/g, ", "))}`}
                target="_blank"
                rel="noopener noreferrer"
                className="flex min-w-0 items-start gap-1 text-sm text-muted-foreground hover:text-foreground"
                title="Open in Maps"
                data-testid="text-client-address"
              >
                <MapPin className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                <span className="min-w-0 md:whitespace-pre-line break-words max-md:text-[13px]">{project.siteAddress}</span>
              </a>
            )}
            {/* SPN-005: the job this list belongs to. */}
            <JobLink module="projects" recordId={project.id} />
            {features?.inventory_app && !itemsLoading && <JobInventoryLink projectId={project.id} revision={itemsRevision} />}
          </div>
        </header>
        <BenchTests materialsId={project.id} />

        <div className="grid min-w-0 grid-cols-1 md:gap-4 lg:grid-cols-2 lg:items-start">
          <Group
            as="div"
            title={!phone && <span id="job-details-heading">Job details</span>}
            bodyClassName="max-md:rounded-b-none max-md:border-b-0"
            testId="section-job-details"
          >
            <Collapsible open={scopeOpen} onOpenChange={setScopeOpen}>
              <CollapsibleTrigger asChild>
                <button
                  type="button"
                  className="flex min-h-10 w-full items-center gap-2 px-3 py-2 text-left md:min-h-11 md:gap-3 md:px-4 md:items-start md:py-2.5 hover:bg-muted/40 active:bg-muted/60"
                  data-testid="button-toggle-scope"
                >
                  <FileText className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                  <span className="min-w-0 flex-1">
                    <span className="block text-[13px] font-medium md:text-[15px] md:leading-[22px]">Scope of Work</span>
                    {!phone && !scopeOpen && (
                      <span className="line-clamp-2 text-[13px] leading-[18px] text-muted-foreground">
                        {scopePreview(project.scopeOfWork) || "No scope of work yet"}
                      </span>
                    )}
                  </span>
                  {scopeOpen ? <ChevronDown className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" /> : <ChevronRight className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />}
                </button>
              </CollapsibleTrigger>
              {phone ? (
                <Dialog open={scopeOpen} onOpenChange={setScopeOpen}>
                  <DialogContent className="flex flex-col overflow-hidden">
                    <DialogHeader>
                      <DialogTitle>Scope of Work</DialogTitle>
                      <DialogDescription className="break-words">{project.name}</DialogDescription>
                      {!editingScope && (
                        <Button variant="outline" className="min-h-11! self-start" onClick={editScope}>
                          <EditIcon /> {project.scopeOfWork ? "Edit scope" : "Add scope"}
                        </Button>
                      )}
                    </DialogHeader>
                    <div className="min-h-0 overflow-y-auto overscroll-contain [overflow-wrap:anywhere]">{scopeBody}</div>
                  </DialogContent>
                </Dialog>
              ) : <CollapsibleContent>{scopeBody}</CollapsibleContent>}
            </Collapsible>
            <ProjectContactDetails key={`contact-${project.id}`} project={project} />
            {canSeePhotos && (photoJob ? (
              <Link href={`~/photos/job-${encodeURIComponent(photoJob)}`}
                className="flex min-h-10 items-center gap-2 px-3 py-2 md:min-h-11 md:gap-3 md:px-4 hover:bg-muted/40 active:bg-muted/60"
                data-testid="link-project-photos">
                <Camera className="h-4 w-4 shrink-0 text-muted-foreground" />
                <span className="min-w-0 flex-1 text-[13px] font-medium md:text-[15px] md:leading-[22px]">Photos</span>
                <ChevronRight className="size-4 text-muted-foreground" />
              </Link>
            ) : (
              <div className="flex min-h-10 items-center gap-2 px-3 py-2 md:min-h-11 md:gap-3 md:px-4" data-testid="project-photos-unavailable">
                <Camera className="size-4 shrink-0 text-muted-foreground" />
                <span className="text-[13px] font-medium md:text-[15px]">Photos</span>
                <span className="ml-auto text-right text-xs md:text-sm text-muted-foreground">
                  {jobLink.isFetching ? "Checking job…" : verified && !link.coreProjectId ? "No CRM job linked" : "Couldn’t verify job"}
                </span>
              </div>
            ))}
            {photoJob && <NetworkPlanner projectId={photoJob} className="flex w-full items-center gap-2 px-3 py-2 text-[13px] font-medium min-h-10 md:gap-3 md:px-4 md:text-[15px] md:min-h-11 hover:bg-muted/40" />}
            <TechnicianChecklist key={`checklist-${id}`} projectName={project.name} projectId={id}
              photoJobId={canSeePhotos ? photoJob : null} scopeOfWork={project.scopeOfWork} />
            <ProjectDocuments projectId={id || ""} />
          </Group>
          <Group as="div" bodyClassName="divide-y-0 max-md:rounded-t-none">
            <ProjectWifiDetails key={`wifi-${project.id}`} project={project} compact={phone} />
          </Group>
        </div>

        {!itemsLoading && !itemError && projectItems.length > 0 && (
          <ProjectLabor items={projectItems} planned={plannedLabor} onChange={setPlannedLabor} />
        )}
        <div className="grid grid-cols-4 w-full min-w-0 rounded-xl bg-card divide-x divide-border/60">
          {stats.map((stat) => (
            <button
              key={stat.label}
              onClick={() => handleFilterClick(stat.filter)}
              className={`flex flex-col items-center px-1 py-1.5 md:items-start md:px-3 md:py-2 text-left transition-colors first:rounded-l-xl last:rounded-r-xl ${
                activeFilter === stat.filter 
                  ? "bg-primary/10" 
                  : "hover:bg-muted/50"
              }`}
              data-testid={`button-filter-${stat.filter}`}
            >
              <span className="text-base md:text-lg font-semibold leading-tight tabular-nums" data-testid={`text-stat-${stat.label.toLowerCase().replace(/\s+/g, '-')}`}>
                {stat.value}
              </span>
              <span className="flex items-center gap-1 text-xs text-muted-foreground">
                <stat.icon className={`h-3 w-3 shrink-0 max-[385px]:hidden ${stat.color}`} />
                {stat.label}
              </span>
            </button>
          ))}
        </div>
        <div className="space-y-4">
          <div className="space-y-2">
            <div className="relative hidden md:block">
              <Search
                className="pointer-events-none absolute left-3 top-1/2 z-10 h-4 w-4 -translate-y-1/2 text-muted-foreground"
                aria-hidden="true"
              />
              <Input
                placeholder="Search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="pl-9"
                data-testid="input-search-items-desktop"
              />
            </div>
            <div className="flex items-center justify-end gap-1 max-md:[&>button]:h-11 max-md:[&>button]:min-w-0! max-md:[&>button]:flex-1 max-md:[&>button]:flex-col max-md:[&>button]:gap-0.5 max-md:[&>button]:px-0 max-md:[&>button]:text-[11px] md:flex-wrap">
              <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon"
                  className="relative h-8 w-8 min-h-0 text-muted-foreground"
                  title="Filter item view"
                  aria-label="Filter item view"
                  data-testid="button-item-view-filter"
                >
                  <Filter className="h-4 w-4" />
                  {statusFilter && (
                    <span className="absolute right-1 top-1 h-1.5 w-1.5 rounded-full bg-primary" />
                  )}
                  <span className="md:hidden">Filter</span>
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start">
                <DropdownMenuItem onClick={() => changeItemView("system")} data-testid="menu-item-view-system">
                  <Check className={`h-4 w-4 mr-2 ${itemView === "system" ? "opacity-100" : "opacity-0"}`} />
                  Room / System
                </DropdownMenuItem>
                <DropdownMenuItem onClick={() => changeItemView("devices")} data-testid="menu-item-view-devices">
                  <Check className={`h-4 w-4 mr-2 ${itemView === "devices" ? "opacity-100" : "opacity-0"}`} />
                  All Devices
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuLabel>Status</DropdownMenuLabel>
                <DropdownMenuItem onClick={() => setStatusFilter(null)} data-testid="menu-status-all">
                  <Check className={`h-4 w-4 mr-2 ${statusFilter === null ? "opacity-100" : "opacity-0"}`} />
                  All statuses
                </DropdownMenuItem>
                {statusOptions.map((option) => (
                  <DropdownMenuItem
                    key={option.id}
                    onClick={() => setStatusFilter(option.value)}
                    data-testid={`menu-status-${option.value.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`}
                  >
                    <Check className={`h-4 w-4 mr-2 ${statusFilter === option.value ? "opacity-100" : "opacity-0"}`} />
                    {equipmentStatusLabel(option.value)}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
            {(!packageSyncReady || packageSyncEnabled) && (
              <Button
                variant="ghost"
                size="sm"
                className="h-8 text-muted-foreground"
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
                <RefreshCw className={`h-4 w-4 md:mr-1 ${syncPackagesMutation.isPending ? "animate-spin" : ""}`} />
                {phone ? "Sync" : !packageSyncReady
                  ? featureSettingsLoading
                    ? "Checking..."
                    : "Sync Unavailable"
                  : !packageSyncEnabled
                    ? "Sync Disabled"
                  : syncPackagesMutation.isPending
                    ? "Syncing..."
                    : "Sync"}
              </Button>
            )}
            {itemView === "system" && (
              <Button
                variant="ghost"
                size="icon"
                className="h-8 w-8 min-h-0 text-muted-foreground"
                onClick={() => expandedGroups.size >= allGroupKeys.length ? collapseAll() : expandAll()}
                aria-label={expandedGroups.size >= allGroupKeys.length ? "Collapse all" : "Expand all"} data-testid="button-toggle-expand"
              >
                <ChevronsUpDown className="h-4 w-4" />
                <span className="md:hidden">{expandedGroups.size >= allGroupKeys.length ? "Collapse" : "Expand"}</span>
              </Button>
            )}
            {itemView === "system" && (
              <Button
                variant="ghost"
                size="icon"
                className="h-8 w-8 min-h-0 text-primary"
                onClick={() => setIsCreatingItem(true)}
                aria-label="Add item" data-testid="button-add-item"
              >
                <Plus className="h-4 w-4" />
                <span className="md:hidden">Add</span>
              </Button>
            )}
            <DropdownMenu onOpenChange={setProjectMenuOpen}>
              <DropdownMenuTrigger asChild>
                <Button variant="ghost" size="icon" className="h-8 w-8 min-h-0 text-muted-foreground" aria-label="More actions" data-testid="button-project-menu">
                  <MoreHorizontal className="h-4 w-4" />
                  <span className="md:hidden">More</span>
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="max-md:[&_[role=menuitem]]:min-h-11">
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
                <DropdownMenuItem
                  onClick={exportToCSV}
                  disabled={featureSettingsLoading || !exportsEnabled}
                  title={exportsEnabled ? "Export project items as CSV" : "Exports are disabled in Settings"}
                  data-testid="menu-export-csv"
                >
                  <FileDown className="h-4 w-4 mr-2" />
                  {exportsEnabled ? "Export to CSV" : "Export · Off in Settings"}
                </DropdownMenuItem>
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
                  className="text-destructive" 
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
              </DropdownMenuContent>
              </DropdownMenu>
            </div>
          </div>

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
                <p className="text-sm text-muted-foreground mb-3">
                  {searchQuery 
                    ? "Try adjusting your search" 
                    : "Add materials to start tracking this project"}
                </p>
                {!searchQuery && itemView === "system" && (
                  <Button onClick={() => setIsCreatingItem(true)} data-testid="button-add-first-item">
                    <Plus className="h-4 w-4 mr-2" />
                    Add Item
                  </Button>
                )}
                {droppedRowsNote && <div className="mt-4">{droppedRowsNote}</div>}
              </CardContent>
            </Card>
          ) : (
            <div className="space-y-5">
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
                  <div key={location} data-material-room={location} className="space-y-2">
                    {/* Location header */}
                    <div className="flex items-center gap-2 px-1 max-md:min-h-9 max-md:pr-3">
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
                          className="max-md:size-3.5 max-md:after:absolute max-md:after:-inset-3"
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
                            className="h-9 min-w-0 flex-1 font-medium md:max-w-48"
                            autoFocus
                            placeholder="Location name"
                            aria-label="Location name"
                            data-testid="input-rename-location"
                          />
                          <Button size="sm" variant="ghost" className="size-9 shrink-0 p-0" onClick={submitRename} disabled={renameGroupMutation.isPending} aria-label="Save location name" data-testid="button-rename-location-confirm">
                            <Check className="h-4 w-4" />
                          </Button>
                          <Button size="sm" variant="ghost" className="size-9 shrink-0 p-0" onClick={() => setRenamingGroup(null)} aria-label="Cancel location name change" data-testid="button-rename-location-cancel">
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
                              size="sm"
                              variant="ghost"
                              className="size-9 shrink-0 p-0 text-muted-foreground hover:text-foreground max-md:order-last"
                              onClick={() => startRename("location", location)}
                              aria-label={`Rename location ${location}`}
                              data-testid={`button-rename-location-${location.toLowerCase().replace(/\s+/g, '-')}`}
                            >
                              <EditIcon />
                            </Button>
                          )}
                        </>
                      )}
                      <span className={`shrink-0 text-xs tabular-nums text-muted-foreground max-md:ml-auto ${renamingGroup?.field === "location" && renamingGroup.oldValue === location ? "max-md:hidden" : ""}`}>
                        {locationItemCount} {locationItemCount === 1 ? "item" : "items"}
                      </span>
                    </div>
                    
                    <LaborLine items={Object.values(groupedByLocationAndSystem[location]).flat()} planned={plannedLabor} />
                    {/* Systems within this location */}
                    <div className="space-y-2 pl-0 md:pl-4">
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
                            <Card className="overflow-visible rounded-xl border-0 shadow-none">
                              <CollapsibleTrigger asChild>
                                <CardHeader 
                                  className="cursor-pointer px-3 py-2.5 space-y-0 rounded-xl bg-card transition-colors hover:bg-muted/40 max-md:py-1"
                                  data-testid={`header-system-${system.toLowerCase().replace(/\s+/g, '-')}`}
                                >
                                  <div className="flex items-center justify-between max-md:min-h-9">
                                    <div className="flex min-w-0 flex-1 items-center gap-2">
                                      {expandedGroups.has(groupKey) ? (
                                        <ChevronDown className="h-4 w-4 text-muted-foreground" />
                                      ) : (
                                        <ChevronRight className="h-4 w-4 text-muted-foreground" />
                                      )}
                                      {isEditMode && renamingGroup?.field === "system" && renamingGroup.oldValue === system ? (
                                        <div className="flex min-w-0 flex-1 items-center gap-2" onClick={(e) => e.stopPropagation()}>
                                          <Input
                                            value={renameValue}
                                            onChange={(e) => setRenameValue(e.target.value)}
                                            onKeyDown={(e) => {
                                              if (e.key === "Enter") submitRename();
                                              if (e.key === "Escape") setRenamingGroup(null);
                                            }}
                                            className="h-9 min-w-0 flex-1 font-medium md:max-w-40"
                                            autoFocus
                                            placeholder="System name"
                                            aria-label="System name"
                                            data-testid="input-rename-system"
                                          />
                                          <Button size="sm" variant="ghost" className="size-9 shrink-0 p-0" onClick={(e) => { e.stopPropagation(); submitRename(); }} disabled={renameGroupMutation.isPending} aria-label="Save system name" data-testid="button-rename-system-confirm">
                                            <Check className="size-4" />
                                          </Button>
                                          <Button size="sm" variant="ghost" className="size-9 shrink-0 p-0" onClick={(e) => { e.stopPropagation(); setRenamingGroup(null); }} aria-label="Cancel system name change" data-testid="button-rename-system-cancel">
                                            <X className="size-4" />
                                          </Button>
                                        </div>
                                      ) : (
                                        <>
                                          <CardTitle className={`min-w-0 [overflow-wrap:anywhere] text-sm font-semibold ${systemTitleColor(system)}`}>{toTitleCase(system)}</CardTitle>
                                          {isEditMode && (
                                            <Button
                                              size="sm"
                                              variant="ghost"
                                              className="size-9 shrink-0 p-0 text-muted-foreground hover:text-foreground"
                                              onClick={(e) => { e.stopPropagation(); startRename("system", system); }}
                                              aria-label={`Rename system ${system}`}
                                              data-testid={`button-rename-system-${system.toLowerCase().replace(/\s+/g, '-')}`}
                                            >
                                              <EditIcon />
                                            </Button>
                                          )}
                                        </>
                                      )}
                                      <span className={`shrink-0 text-xs tabular-nums text-muted-foreground max-md:ml-auto ${renamingGroup?.field === "system" && renamingGroup.oldValue === system ? "max-md:hidden" : ""}`}>
                                        {items.length} {items.length === 1 ? "item" : "items"}
                                      </span>
                                    </div>
                                  </div>
                                  <LaborLine items={items} planned={plannedLabor} />
                                </CardHeader>
                              </CollapsibleTrigger>
                              <CollapsibleContent>
                                <CardContent className="p-0 border-t border-border/60">
                                  <MaterialsTable
                                    planned={plannedLabor}
                                    items={items} 
                                    onItemClick={(itemId) => setSelectedItemId(itemId)}
                                    projectId={id!}
                                    isEditMode={isEditMode}
                                    selectedItems={selectedItems}
                                    onToggleSelect={toggleSelect}
                                    onBatchSelect={batchSelect}
                                    packageMatches={packageMatchMap}
                                  />
                                </CardContent>
                              </CollapsibleContent>
                            </Card>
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

      <ItemDrawer 
        itemId={selectedItemId} 
        projectId={id!}
        packageTrackingNumber={selectedItemId ? packageMatchMap.get(selectedItemId)?.trackingNumber : undefined}
        onClose={() => setSelectedItemId(null)}
        readOnly={false}
      />
      {isCreatingItem && (
        <ItemDrawer 
          itemId={null}
          projectId={id!}
          onClose={() => setIsCreatingItem(false)}
          mode="create"
        />
      )}

      {/* Floating action bar for edit mode */}
      {isEditMode && itemView === "system" && createPortal(
        <div data-floating-bar="" className="fixed left-1/2 -translate-x-1/2 z-[9999] flex flex-col items-center gap-2 bottom-[var(--shell-accessory-bottom)] project-toolbar">
          {/* Secondary bulk action bubbles */}
          <div inert={!bulkMenuOpen} className={`flex items-center gap-1.5 px-2 project-bulk-actions ${bulkMenuOpen ? "opacity-100" : "opacity-0 pointer-events-none"}`}>
            {/* Bulk Staged dropdown */}
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  variant="outline"
                  size="sm"
                  className="rounded-full shadow-lg bg-card text-xs h-8 px-2.5"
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
                  className="rounded-full shadow-lg bg-card text-xs h-8 px-2.5"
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
                  className="text-muted-foreground"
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
                  className="rounded-full shadow-lg bg-card text-xs h-8 px-2.5"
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
                  className="text-muted-foreground"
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
                  className="rounded-full shadow-lg bg-card text-xs h-8 px-2.5"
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
              className="rounded-full"
              onClick={() => setShowDeleteDialog(true)}
              disabled={selectedItems.size === 0 || deleteItemsMutation.isPending}
              aria-label="Delete selected items"
              data-testid="button-delete-selected"
            >
              <Trash2 className="h-4 w-4" />
            </Button>
            <Button
              variant={bulkMenuOpen ? "default" : "outline"}
              size="sm"
              className="rounded-full"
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
              className="rounded-full"
              onClick={exitEditMode}
              data-testid="button-cancel-edit-mode"
            >
              Done
            </Button>
          </div>
        </div>,
        document.body
      )}

      {/* The job page's accessory on phones (D-50, D-51): search, and the pencil for edit mode in the Room / System
          view, one floating row above the safe area (--shell-accessory-bottom); marked
          data-floating-bar so the page's end scrolls clear of it and overlays cover it. Hidden while editing, viewing
          or creating an item. On desktop only the pencil floats. */}
      {!projectMenuOpen && !isEditMode && !selectedItemId && !isCreatingItem && createPortal(
        <div
          className={`project-material-search fixed bottom-[var(--shell-accessory-bottom)] right-4 z-[9998] flex items-center gap-2 md:bottom-6 md:right-6 ${itemView === "system" ? "" : "md:hidden"} left-4 md:left-auto`}
          style={{ paddingLeft: 'env(safe-area-inset-left)', paddingRight: 'env(safe-area-inset-right)' }}
          data-floating-bar=""
          data-testid="project-accessory"
        >
          <div className="relative min-w-0 flex-1 md:hidden">
            <Search
              className="pointer-events-none absolute left-4 top-1/2 z-10 h-4 w-4 -translate-y-1/2 text-zinc-300"
              aria-hidden="true"
            />
            <Input
              placeholder="Search"
              aria-label="Search project items"
              enterKeyHint="search"
              onKeyDown={e => { if (e.key === "Enter" && !e.nativeEvent.isComposing) e.currentTarget.blur(); }}
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="h-11 rounded-full! border !border-white/10 bg-[#1b1b1f]/85 pl-11 pr-4 text-base text-zinc-100 placeholder:text-zinc-400 shadow-[0_10px_30px_rgba(0,0,0,0.38),inset_0_1px_0_rgba(255,255,255,0.16),inset_0_-1px_0_rgba(0,0,0,0.38)] backdrop-blur-2xl backdrop-saturate-150 transition-colors focus:!outline-0 focus:!outline-none focus-visible:!border-white/10 focus-visible:!bg-[#1b1b1f]/85 focus-visible:!outline-0 focus-visible:!outline-none focus-visible:!ring-0 focus-visible:!ring-offset-0"
              data-testid="input-search-items-mobile"
            />
          </div>
          {itemView === "system" && (
            <button
              className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-secondary text-secondary-foreground hover:bg-surface-sunk"
              onClick={() => setIsEditMode(true)}
              aria-label="Edit items"
              data-testid="button-toggle-edit-mode"
            >
              <EditIcon />
            </button>
          )}
        </div>,
        document.body
      )}

      {/* Delete confirmation dialog */}
      <AlertDialog open={showDeleteDialog} onOpenChange={setShowDeleteDialog}>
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
