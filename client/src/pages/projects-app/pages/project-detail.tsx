// A job's materials list (route /jobs/projects/:slug), rebuilt phone first on the design system (D-45,
// docs/design-system/): JobHeader on top (stage, number, name, customer and total, address with Directions, one
// primary action by role, everything else behind "…"), then SectionBands: Instructions, Equipment and materials,
// Packages, Site and contact, Photos, Documents and manuals, Schedule, History. Data and behaviour are unchanged.
import { equipmentStatusLabel } from "@shared/projects/equipment-status";
import { PROJECT_STAGES, projectStageOrder } from "@shared/project-stages";
import type { JobRef } from "@shared/job-links";
import { JobLink } from "@/components/job-link";
import { DToolsDiffPanel } from "@/pages/projects-app/components/dtools-diff";
import { useParams, Link, useLocation } from "wouter";
import { useQuery, useMutation } from "@tanstack/react-query";
import { useState, useEffect, useRef } from "react";
import { Checkbox } from "@/components/ui/checkbox";
import { Button } from "@/components/ui/button";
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
  ArrowRight,
  Search,
  FileDown,
  Copy,
  Archive,
  Trash2,
  Package,
  CheckCircle2,
  Wrench,
  ChevronDown,
  ChevronRight,
  Plus,
  Check,
  ChevronsUpDown,
  Pencil,
  X,
  XCircle,
  ClipboardList,
  RefreshCw,
  MapPin,
  CalendarSearch,
  Filter,
  Loader2,
  Sparkles,
  Camera,
  ExternalLink,
  Briefcase,
  Clock,
  RotateCcw,
  Truck,
  Images,
  BookOpen,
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
import { BandStack, EmptyState, IconButton, JobHeader, ListRow, SectionBand, StatusBadge, type JobHeaderProps, type JobMenuItem } from "@/components/ds";
import { get } from "@/lib/api";
import type { AuthState } from "@/lib/types";
import { cn } from "@/lib/utils";
import type { LifecycleView } from "@/pages/crm/job-lifecycle";
import type { Project, Item, ProjectWithStats, DropdownOption } from "@shared/schema/projects";
import { ItemDrawer } from "@/pages/projects-app/components/item-drawer";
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
import { useFeatureSettings } from "@/pages/projects-app/hooks/use-feature-settings";
import { visibleProjectItems } from "@shared/projects/item-visibility";

/** "Tue, Dec 16" (date-only values are read as that local day). */
const longDate = (d: string | null | undefined) =>
  d ? new Date(d.length === 10 ? `${d}T12:00:00` : d).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" }) : "—";

export default function ProjectDetail() {
  const { id: routeId } = useParams<{ id: string }>();
  const [, navigate] = useLocation();
  const { data: projects, isLoading, isError } = useQuery<ProjectWithStats[]>({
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
  if (isError) return <div className="p-6">Could not load the project. Please refresh to try again.</div>;
  if (!project) return <div className="p-6">Project not found. <Link href="/">Back to projects</Link></div>;
  return <ProjectDetailContent key={project.id} id={project.id} />;
}

function ProjectDetailContent({ id }: { id: string }) {
  const [, navigate] = useLocation();
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedItemId, setSelectedItemId] = useState<string | null>(null);
  const [isCreatingItem, setIsCreatingItem] = useState(false);
  const [expandedGroups, setExpandedGroups] = useState<Set<string>>(new Set());
  const [isEditMode, setIsEditMode] = useState(false);
  const [selectedItems, setSelectedItems] = useState<Set<string>>(new Set());
  const [showDeleteDialog, setShowDeleteDialog] = useState(false);
  const [activeFilter, setActiveFilter] = useState<string | null>(null);
  const [statusFilter, setStatusFilter] = useState<string | null>(null);
  const [itemView, setItemView] = useState<"system" | "devices">("system");
  const [scopeOpen, setScopeOpen] = useState(false);
  const [editingScope, setEditingScope] = useState(false);
  const [scopeText, setScopeText] = useState("");
  const [renamingGroup, setRenamingGroup] = useState<{ field: "system" | "location"; oldValue: string } | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const [editingName, setEditingName] = useState(false);
  const [nameText, setNameText] = useState("");
  const renameStartedAt = useRef(0);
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

  const [showFloatingBar, setShowFloatingBar] = useState(false);
  const [isBarActive, setIsBarActive] = useState(false);
  const [bulkMenuOpen, setBulkMenuOpen] = useState(false);

  useEffect(() => {
    if (isEditMode) {
      setShowFloatingBar(true);
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          setIsBarActive(true);
        });
      });
    } else {
      setIsBarActive(false);
      const timer = setTimeout(() => setShowFloatingBar(false), 300);
      return () => clearTimeout(timer);
    }
  }, [isEditMode]);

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

  const { data: project, isLoading: projectLoading } = useQuery<ProjectWithStats>({
    queryKey: ["/api/projects", id],
  });

  const { data: items, isLoading: itemsLoading } = useQuery<Item[]>({
    queryKey: ["/api/projects", id, "items"],
    enabled: !!id,
  });

  const { data: dropdownOptions = [] } = useQuery<DropdownOption[]>({
    queryKey: ["/api/dropdown-options"],
  });


  // D-45 job header: the job this list belongs to (its stage, number, customer and total), the person's role, and
  // for technicians whether they are on the clock. These come from ProTech OS, not the module's API.
  const { data: jobLink } = useQuery<{ coreProjectId: string | null; job: JobRef | null; canEdit: boolean }>({
    queryKey: ["job-link", "projects", id],
    queryFn: () => get(`/api/jobs/links/projects/${encodeURIComponent(id)}`),
    staleTime: 30_000,
    retry: false,
  });
  const coreId = jobLink?.coreProjectId ?? null;
  const { data: coreJob } = useQuery<{ id: string; name: string; number: string | null; dtoolsStage: string | null; priceCents: number | null; customerName?: string | null }>({
    queryKey: ["os", "crm-project", coreId],
    queryFn: () => get(`/api/crm/projects/${coreId}`),
    enabled: !!coreId,
    staleTime: 60_000,
    retry: false,
  });
  const { data: life } = useQuery<LifecycleView>({
    queryKey: ["os", "lifecycle", coreId],
    queryFn: () => get(`/api/lifecycle/jobs/${coreId}`),
    enabled: !!coreId,
    staleTime: 30_000,
    retry: false,
  });
  const { data: authState } = useQuery<AuthState>({ queryKey: ["os", "auth-state"], queryFn: () => get("/api/auth/state"), staleTime: 60_000, retry: false });
  const me = authState?.user ?? null;
  const isTechnician = me?.role === "technician";
  const { data: activeShift } = useQuery<unknown>({
    queryKey: ["os", "active-shift"],
    queryFn: () => get("/api/timeclock/time-entries/active"),
    enabled: isTechnician,
    staleTime: 30_000,
    retry: false,
  });
  const manualsEnabled = Boolean(features?.manuals);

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

  const refreshScopeMutation = useMutation({
    mutationFn: async () => {
      const res = await apiRequest("POST", `/api/projects/${id}/refresh-scope-from-dtools`);
      return res.json() as Promise<{ changed: boolean; message?: string }>;
    },
    onSuccess: (data) => {
      queryClient.invalidateQueries({ queryKey: ["/api/projects", id] });
      queryClient.invalidateQueries({ queryKey: ["/api/projects"] });
      queryClient.invalidateQueries({ queryKey: ["/api/projects", id, "technician-checklist"] });
      toast({
        title: data.changed ? "Scope refreshed" : "Scope unchanged",
        description: data.message,
      });
    },
    onError: (error: Error) => {
      const raw = error?.message || "";
      let description = "Could not refresh the scope from D-Tools.";
      try {
        const body = JSON.parse(raw.slice(raw.indexOf(":") + 1));
        if (typeof body?.message === "string") description = body.message;
      } catch {}
      toast({ title: "Refresh failed", description, variant: "destructive" });
    },
  });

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
    { label: "Total", value: project.totalItems, tone: "text-ink", filter: "total" },
    { label: "Unstaged", value: project.unaccountedItems, tone: project.unaccountedItems ? "text-warn" : "text-ink", filter: "not-ready" },
    { label: "Staged", value: project.readyItems, tone: "text-ok", filter: "ready" },
    { label: "Installed", value: project.installedItems, tone: "text-brand-ink", filter: "installed" },
  ];

  const saveName = () => {
    const trimmed = nameText.trim();
    if (trimmed && trimmed !== project.name) updateProjectMutation.mutate({ name: trimmed });
    setEditingName(false);
  };

  // The job header (D-45): stage, number, customer and total come from the linked job when there is one.
  const stage = life?.projectStage ?? coreJob?.dtoolsStage ?? null;
  const jobNumber = coreJob?.number ?? jobLink?.job?.number ?? project.dtoolsProjectNumber ?? null;
  const customer = coreJob?.customerName ?? jobLink?.job?.customerName ?? project.clientName ?? null;
  const statusWord = project.status && project.status !== "Active" ? (project.status === "Complete" ? "Completed" : project.status === "On Hold" ? "On hold" : project.status) : null;
  const customerLine = customer || statusWord ? [customer, statusWord].filter(Boolean).join(" · ") : undefined;
  const total = coreJob?.priceCents != null ? (coreJob.priceCents / 100).toLocaleString("en-US", { style: "currency", currency: "USD" }) : undefined;
  const runsJobs = !!(life?.permissions.runsJobs || me?.isAdmin || me?.role === "project_manager");
  const stageIndex = projectStageOrder(stage);
  const nextStage = stageIndex >= PROJECT_STAGES.length ? null : PROJECT_STAGES[stageIndex + 1] ?? null;
  // One primary action, by role and state: technicians clock in or out (Time Clock); whoever runs the job takes
  // the next stage step on the job page, where the stage control lives; with no job linked, finish the list.
  const completeAsPrimary = !isTechnician && runsJobs && !coreId && project.status !== "Complete";
  const primaryAction: JobHeaderProps["primaryAction"] = isTechnician
    ? { label: activeShift ? "Clock out" : "Clock in", icon: Clock, href: "~/timeclock", testId: "button-job-clock" }
    : coreId && runsJobs
      ? {
          label: stageIndex >= PROJECT_STAGES.length ? "Set the stage" : nextStage ? `Move to ${nextStage}` : "Open job",
          icon: stageIndex < PROJECT_STAGES.length && !nextStage ? Briefcase : ArrowRight,
          href: `~/projects/${coreId}`,
          testId: "button-job-next-stage",
        }
      : completeAsPrimary
        ? { label: "Mark complete", icon: Check, onClick: markComplete, disabled: updateProjectMutation.isPending, testId: "button-job-mark-complete" }
        : coreId
          ? { label: "Open job", icon: Briefcase, href: `~/projects/${coreId}`, testId: "button-job-open" }
          : undefined;
  const menu: JobMenuItem[] = [
    { label: "Rename", icon: Pencil, onSelect: () => { renameStartedAt.current = Date.now(); setNameText(project.name); setEditingName(true); }, testId: "button-edit-project-name" },
    ...(coreId && primaryAction?.href !== `~/projects/${coreId}` ? [{ label: "Open job", icon: Briefcase, onSelect: () => navigate(`~/projects/${coreId}`), testId: "menu-open-job" }] : []),
    ...(completeAsPrimary ? [] : project.status !== "Complete"
      ? [{ label: "Mark complete", icon: Check, onSelect: markComplete, testId: "menu-mark-complete" }]
      : [{ label: "Mark active", icon: RotateCcw, onSelect: markActive, testId: "menu-mark-active" }]),
    { label: "Export to CSV", icon: FileDown, onSelect: exportToCSV, testId: "menu-export-csv" },
    {
      label: syncCalendarMutation.isPending ? "Checking calendar..." : "Get client info from calendar",
      icon: CalendarSearch,
      onSelect: () => { if (!syncCalendarMutation.isPending) syncCalendarMutation.mutate(); },
      testId: "menu-sync-calendar",
    },
    { label: "Duplicate", icon: Copy, onSelect: () => { if (!duplicateProjectMutation.isPending) duplicateProjectMutation.mutate(); }, testId: "menu-duplicate" },
    { label: "Archive", icon: Archive, onSelect: archiveProject, testId: "menu-archive" },
    {
      label: "Delete",
      icon: Trash2,
      destructive: true,
      onSelect: () => {
        if (confirm("Are you sure you want to delete this project? This cannot be undone.")) deleteProjectMutation.mutate();
      },
      testId: "menu-delete",
    },
  ];

  const handleFilterClick = (filter: string) => {
    if (activeFilter === filter) {
      setActiveFilter(null);
    } else {
      setActiveFilter(filter);
      expandAll();
    }
  };

  const statusTone = (s: string) => /deliver|on-?site|arrived/i.test(s) ? "ok" as const : /exception|fail|return/i.test(s) ? "danger" as const : /transit|shipped|out for/i.test(s) ? "info" as const : "neutral" as const;
  const scopePreview = (project.scopeOfWork || "").split("\n").map((l) => l.replace(/^[\s#*\-•]+/, "").trim()).find(Boolean);

  return (
      <div className="flex-1 overflow-x-hidden">
        {/* Phones: room below the last band for the search bar docked above the tab bar. */}
        <div className="mx-auto min-w-0 max-w-5xl space-y-4 px-4 pb-28 pt-2 sm:px-6 md:space-y-6 md:pb-12 md:pt-6">
        <div className="flex items-center justify-between gap-2">
          <Button variant="ghost" size="sm" asChild className="-ml-2 text-ink-muted">
            <Link href="/" data-testid="button-back"><ArrowLeft />Jobs</Link>
          </Button>
        </div>

        <JobHeader
          stage={stage}
          jobNumber={jobNumber}
          title={editingName ? (
            <span className="flex items-center gap-1">
              <Input
                value={nameText}
                onChange={(e) => setNameText(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") saveName();
                  else if (e.key === "Escape") setEditingName(false);
                }}
                autoFocus
                onBlur={(e) => {
                  // The "…" menu hands focus back to its button as it finishes closing; keep it in the name field.
                  const to = e.relatedTarget as HTMLElement | null;
                  if (to?.dataset.testid === "button-job-more" && Date.now() - renameStartedAt.current < 1500) e.currentTarget.focus({ preventScroll: true });
                }}
                aria-label="Job name"
                className="h-auto min-w-0 flex-1 py-1 text-[20px] font-semibold"
                data-testid="input-project-name"
              />
              <IconButton icon={Check} aria-label="Save name" onClick={saveName} testId="button-save-project-name" />
              <IconButton icon={X} aria-label="Cancel rename" onClick={() => setEditingName(false)} testId="button-cancel-project-name" />
            </span>
          ) : (
            <span data-testid="text-project-name">{project.name}</span>
          )}
          customer={customerLine}
          total={total}
          address={project.siteAddress}
          primaryAction={primaryAction}
          menu={menu}
        />

        <BandStack testId="section-job-details">
          {/* Instructions: the scope of work (D-Tools' or typed here) and the technician checklist built from it. */}
          <SectionBand
            title="Instructions"
            wide
            action={
              <Button variant="ghost" size="sm" onClick={() => setScopeOpen(!scopeOpen)} aria-expanded={scopeOpen} data-testid="button-toggle-scope">
                {scopeOpen ? <ChevronDown /> : <ChevronRight />}{scopeOpen ? "Hide scope" : "Scope of work"}
              </Button>
            }
            testId="band-instructions"
          >
            {!scopeOpen && (
              <p className="mb-3 line-clamp-2 text-[15px] leading-[22px] text-ink-muted">{scopePreview || "No scope of work yet."}</p>
            )}
            <Collapsible open={scopeOpen} onOpenChange={setScopeOpen}>
              <CollapsibleContent>
                <div className="mb-4 rounded-xl border border-line p-3">
                  {project.dtoolsProjectId ? (
                    <div className="space-y-2" data-testid="text-scope-of-work">
                      {project.scopeOfWork ? (
                        <FormattedScope value={project.scopeOfWork} />
                      ) : (
                        <p className="text-small text-ink-muted">No scope of work from D-Tools yet.</p>
                      )}
                      <div className="flex flex-wrap items-center justify-end gap-2">
                        <span className="text-small text-ink-muted">Scope of work comes from D-Tools.</span>
                        <Button
                          variant="secondary"
                          size="sm"
                          onClick={() => refreshScopeMutation.mutate()}
                          disabled={refreshScopeMutation.isPending}
                          data-testid="button-refresh-scope-dtools"
                        >
                          {refreshScopeMutation.isPending ? <Loader2 className="animate-spin" /> : <RefreshCw />}
                          {refreshScopeMutation.isPending ? "Refreshing…" : "Refresh scope from D-Tools"}
                        </Button>
                      </div>
                    </div>
                  ) : editingScope ? (
                    <div className="space-y-2">
                      <Textarea
                        value={scopeText}
                        onChange={(e) => setScopeText(e.target.value)}
                        placeholder="Enter scope of work details..."
                        className="min-h-[120px]"
                        data-testid="input-scope-of-work"
                      />
                      <div className="flex flex-wrap justify-end gap-2">
                        <Button
                          variant="secondary"
                          size="sm"
                          onClick={() => formatScopeMutation.mutate(scopeText)}
                          disabled={featureSettingsLoading || !aiScopeFormattingEnabled || !scopeText.trim() || formatScopeMutation.isPending}
                          title={aiScopeFormattingEnabled ? "Clean up spacing, headings and bullets without changing wording" : "AI scope formatting is disabled in Settings"}
                          data-testid="button-format-scope"
                        >
                          {formatScopeMutation.isPending ? <Loader2 className="animate-spin" /> : <Sparkles />}
                          {formatScopeMutation.isPending ? "Formatting…" : "Auto format"}
                        </Button>
                        {!aiScopeFormattingEnabled && !featureSettingsLoading && (
                          <span className="self-center text-small text-ink-muted">AI scope formatting is disabled in Settings.</span>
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
                      role="button"
                      tabIndex={0}
                      className="group min-h-[40px] cursor-pointer rounded-md"
                      onClick={() => {
                        setScopeText(project?.scopeOfWork || "");
                        setEditingScope(true);
                      }}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          setScopeText(project?.scopeOfWork || "");
                          setEditingScope(true);
                        }
                      }}
                      data-testid="text-scope-of-work"
                    >
                      {project?.scopeOfWork ? (
                        <FormattedScope value={project.scopeOfWork} />
                      ) : (
                        <p className="text-small text-ink-muted">Tap to add the scope of work…</p>
                      )}
                      <Pencil className="float-right mt-1 h-3 w-3 text-ink-muted opacity-0 group-hover:opacity-100" />
                    </div>
                  )}
                </div>
              </CollapsibleContent>
            </Collapsible>
            <TechnicianChecklist projectId={id} scopeOfWork={project.scopeOfWork} />
          </SectionBand>

          {/* Equipment and materials: the checklist itself (stage, take, install), grouped by room then system. */}
          <SectionBand
            title="Equipment and materials"
            status={project.totalItems ? `${project.readyItems} of ${project.totalItems} staged` : undefined}
            wide
            testId="band-equipment"
          >
            <div className="space-y-3">
              <div className="grid w-full min-w-0 grid-cols-4 gap-1" role="group" aria-label="Filter equipment">
                {stats.map((stat) => (
                  <button
                    key={stat.label}
                    type="button"
                    onClick={() => handleFilterClick(stat.filter)}
                    aria-pressed={activeFilter === stat.filter}
                    className={cn(
                      "flex min-h-11 flex-col items-center justify-center rounded-xl px-1 py-1.5 focus-visible:outline-2 focus-visible:outline-brand",
                      activeFilter === stat.filter ? "bg-brand-soft" : "hover:bg-surface-sunk",
                    )}
                    data-testid={`button-filter-${stat.filter}`}
                  >
                    <span
                      className={cn("text-title tabular-nums", activeFilter === stat.filter ? "text-brand" : stat.tone)}
                      data-testid={`text-stat-${stat.label.toLowerCase().replace(/\s+/g, '-')}`}
                    >
                      {stat.value}
                    </span>
                    <span className={cn("text-small", activeFilter === stat.filter ? "text-brand" : "text-ink-muted")}>{stat.label}</span>
                  </button>
                ))}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <div className="relative hidden min-w-0 flex-1 md:block">
                  <Search className="pointer-events-none absolute left-3 top-1/2 z-10 h-4 w-4 -translate-y-1/2 text-ink-muted" aria-hidden="true" />
                  <Input
                    placeholder="Search equipment"
                    aria-label="Search equipment"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    className="pl-9"
                    data-testid="input-search-items-desktop"
                  />
                </div>
                <div className="ml-auto flex items-center gap-2">
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <Button
                        variant="secondary"
                        size="icon"
                        className="relative"
                        title="Filter item view"
                        aria-label="Filter item view"
                        data-testid="button-item-view-filter"
                      >
                        <Filter />
                        {statusFilter && <span className="absolute right-1 top-1 h-1.5 w-1.5 rounded-full bg-brand" />}
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end">
                      <DropdownMenuItem onClick={() => changeItemView("system")} data-testid="menu-item-view-system">
                        <Check className={itemView === "system" ? "opacity-100" : "opacity-0"} />
                        Room / system
                      </DropdownMenuItem>
                      <DropdownMenuItem onClick={() => changeItemView("devices")} data-testid="menu-item-view-devices">
                        <Check className={itemView === "devices" ? "opacity-100" : "opacity-0"} />
                        All devices
                      </DropdownMenuItem>
                      <DropdownMenuSeparator />
                      <DropdownMenuLabel>Status</DropdownMenuLabel>
                      <DropdownMenuItem onClick={() => setStatusFilter(null)} data-testid="menu-status-all">
                        <Check className={statusFilter === null ? "opacity-100" : "opacity-0"} />
                        All statuses
                      </DropdownMenuItem>
                      {statusOptions.map((option) => (
                        <DropdownMenuItem
                          key={option.id}
                          onClick={() => setStatusFilter(option.value)}
                          data-testid={`menu-status-${option.value.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`}
                        >
                          <Check className={statusFilter === option.value ? "opacity-100" : "opacity-0"} />
                          {equipmentStatusLabel(option.value)}
                        </DropdownMenuItem>
                      ))}
                    </DropdownMenuContent>
                  </DropdownMenu>
                  {itemView === "system" && (
                    <Button
                      variant="secondary"
                      size="icon"
                      aria-label={expandedGroups.size >= allGroupKeys.length ? "Collapse all groups" : "Expand all groups"}
                      onClick={() => expandedGroups.size >= allGroupKeys.length ? collapseAll() : expandAll()}
                      data-testid="button-toggle-expand"
                    >
                      <ChevronsUpDown />
                    </Button>
                  )}
                  {itemView === "system" && (
                    <Button size="sm" onClick={() => setIsCreatingItem(true)} data-testid="button-add-item">
                      <Plus />Add item
                    </Button>
                  )}
                </div>
              </div>

          {itemsLoading ? (
            <div className="space-y-3">
              {[1, 2, 3].map((i) => (
                <Skeleton key={i} className="h-32" />
              ))}
            </div>
          ) : !hasVisibleItems ? (
            <EmptyState
              icon={Package}
              title="No items found"
              description={searchQuery ? "Try adjusting your search" : "Add materials to start tracking this job"}
              action={!searchQuery && itemView === "system" ? (
                <Button onClick={() => setIsCreatingItem(true)} data-testid="button-add-first-item"><Plus />Add item</Button>
              ) : undefined}
              className="border-0 shadow-none"
            />
          ) : (
            <div className="space-y-5">
              {isEditMode && itemView === "system" && (() => {
                const selectedInView = filteredItems.filter(item => selectedItems.has(item.id)).length;
                const allInViewSelected = filteredItems.length > 0 && selectedInView === filteredItems.length;
                return (
                  <div className="flex items-center gap-2 px-1">
                    <Checkbox
                      checked={allInViewSelected}
                      onCheckedChange={() => {
                        setSelectedItems(prev => {
                          const next = new Set(prev);
                          if (allInViewSelected) {
                            filteredItems.forEach(item => next.delete(item.id));
                          } else {
                            filteredItems.forEach(item => next.add(item.id));
                          }
                          return next;
                        });
                      }}
                      data-testid="checkbox-select-all-items"
                    />
                    <span className="text-small text-ink-muted">
                      Select all ({selectedInView} of {filteredItems.length} selected)
                    </span>
                  </div>
                );
              })()}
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
                  <div key={location} className="space-y-2">
                    {/* Location header */}
                    <div className="flex items-center gap-2 px-1">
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
                          data-testid={`checkbox-location-${location.toLowerCase().replace(/\s+/g, '-')}`}
                        />
                      )}
                      {isEditMode && renamingGroup?.field === "location" && renamingGroup.oldValue === location ? (
                        <div className="flex items-center gap-1">
                          <Input
                            value={renameValue}
                            onChange={(e) => setRenameValue(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === "Enter") submitRename();
                              if (e.key === "Escape") setRenamingGroup(null);
                            }}
                            className="h-9 w-48 font-semibold"
                            autoFocus
                            placeholder="Location name"
                            data-testid="input-rename-location"
                          />
                          <IconButton icon={Check} aria-label="Save location name" onClick={submitRename} disabled={renameGroupMutation.isPending} testId="button-rename-location-confirm" />
                          <IconButton icon={X} aria-label="Cancel rename" onClick={() => setRenamingGroup(null)} testId="button-rename-location-cancel" />
                        </div>
                      ) : (
                        <>
                          <h3 className="text-heading text-ink" data-testid={`header-location-${location.toLowerCase().replace(/\s+/g, '-')}`}>
                            {location}
                          </h3>
                          {isEditMode && (
                            <IconButton
                              icon={Pencil}
                              aria-label={`Rename ${location}`}
                              onClick={() => startRename("location", location)}
                              testId={`button-rename-location-${location.toLowerCase().replace(/\s+/g, '-')}`}
                            />
                          )}
                        </>
                      )}
                      <span className="text-small text-ink-muted">{locationItemCount} items</span>
                    </div>

                    {/* Systems within this location */}
                    <div className="space-y-2">
                      {systemsInLocation.map((system) => {
                        const groupKey = `${location}|${system}`;
                        const items = groupedByLocationAndSystem[location][system];

                        return (
                          <Collapsible
                            key={groupKey}
                            open={expandedGroups.has(groupKey)}
                            onOpenChange={() => toggleGroup(groupKey)}
                          >
                            <div className="overflow-visible rounded-xl border border-line bg-surface">
                              <CollapsibleTrigger asChild>
                                <div
                                  role="button"
                                  tabIndex={0}
                                  className="sticky top-0 z-10 flex min-h-11 cursor-pointer items-center gap-2 rounded-t-xl border-b border-line bg-surface px-3 py-2 hover:bg-surface-sunk/60"
                                  data-testid={`header-system-${system.toLowerCase().replace(/\s+/g, '-')}`}
                                >
                                  {expandedGroups.has(groupKey) ? <ChevronDown className="h-4 w-4 text-ink-muted" /> : <ChevronRight className="h-4 w-4 text-ink-muted" />}
                                  {isEditMode && renamingGroup?.field === "system" && renamingGroup.oldValue === system ? (
                                    <div className="flex items-center gap-1" onClick={(e) => e.stopPropagation()}>
                                      <Input
                                        value={renameValue}
                                        onChange={(e) => setRenameValue(e.target.value)}
                                        onKeyDown={(e) => {
                                          if (e.key === "Enter") submitRename();
                                          if (e.key === "Escape") setRenamingGroup(null);
                                        }}
                                        className="h-9 w-40 font-semibold"
                                        autoFocus
                                        placeholder="System name"
                                        data-testid="input-rename-system"
                                      />
                                      <IconButton icon={Check} aria-label="Save system name" onClick={(e) => { e.stopPropagation(); submitRename(); }} disabled={renameGroupMutation.isPending} testId="button-rename-system-confirm" />
                                      <IconButton icon={X} aria-label="Cancel rename" onClick={(e) => { e.stopPropagation(); setRenamingGroup(null); }} testId="button-rename-system-cancel" />
                                    </div>
                                  ) : (
                                    <>
                                      <span className="text-[15px] font-semibold leading-[22px] text-ink">{toTitleCase(system)}</span>
                                      {isEditMode && (
                                        <IconButton
                                          icon={Pencil}
                                          aria-label={`Rename ${system}`}
                                          onClick={(e) => { e.stopPropagation(); startRename("system", system); }}
                                          testId={`button-rename-system-${system.toLowerCase().replace(/\s+/g, '-')}`}
                                        />
                                      )}
                                    </>
                                  )}
                                  <span className="text-small text-ink-muted">{items.length} items</span>
                                </div>
                              </CollapsibleTrigger>
                              <CollapsibleContent>
                                <MaterialsTable
                                  items={items}
                                  onItemClick={(itemId) => setSelectedItemId(itemId)}
                                  projectId={id!}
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
          </SectionBand>

          {/* Packages: what the Package Tracker matched to this job's items. */}
          <SectionBand
            title="Packages"
            status={packageMatches.length ? `${packageMatches.length} matched` : undefined}
            action={(!packageSyncReady || packageSyncEnabled) ? (
              <Button
                variant="ghost"
                size="sm"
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
                <RefreshCw className={syncPackagesMutation.isPending ? "animate-spin" : ""} />
                {!packageSyncReady
                  ? featureSettingsLoading
                    ? "Checking..."
                    : "Sync unavailable"
                  : !packageSyncEnabled
                    ? "Sync disabled"
                  : syncPackagesMutation.isPending
                    ? "Syncing..."
                    : "Sync"}
              </Button>
            ) : undefined}
            testId="band-packages"
          >
            {packageMatches.length ? (
              <ul className="-mx-4 divide-y divide-line md:mx-0 md:overflow-hidden md:rounded-xl md:border md:border-line" data-testid="list-package-matches">
                {packageMatches.map((m) => (
                  <ListRow
                    key={`${m.itemId}-${m.trackingNumber}`}
                    icon={Truck}
                    tone={statusTone(m.packageStatus)}
                    title={m.itemName}
                    meta={[m.carrier, m.trackingNumber, m.packageName].filter(Boolean).join(" · ")}
                    end={<StatusBadge tone={statusTone(m.packageStatus)}>{m.packageStatus || "Unknown"}</StatusBadge>}
                    onClick={() => setSelectedItemId(m.itemId)}
                    testId={`row-package-${m.itemId}`}
                  />
                ))}
              </ul>
            ) : (
              <p className="text-small text-ink-muted" data-testid="text-no-package-matches">
                {packageSyncReady && !packageSyncEnabled
                  ? "Package Tracker sync is off in Settings."
                  : "No packages matched yet. Sync checks the Package Tracker for this job's items."}
              </p>
            )}
          </SectionBand>

          {/* Site and contact: who to call, and the Wi-Fi on site. */}
          <SectionBand title="Site and contact" testId="band-contact">
            <div className="space-y-4">
              <ProjectContactDetails key={project.id} project={project} />
              <ProjectWifiDetails key={`wifi-${project.id}`} project={project} />
            </div>
          </SectionBand>

          {/* Photos: CompanyCam and the job's photos in ProTech OS. */}
          <SectionBand title="Photos" testId="section-company-cam">
            <ul className="-mx-4 divide-y divide-line md:mx-0 md:overflow-hidden md:rounded-xl md:border md:border-line">
              {project.companyCamUrl ? (
                <ListRow icon={Camera} tone="info" title="CompanyCam photos" meta="Opens CompanyCam" href={project.companyCamUrl} end={<ExternalLink className="size-4" />} chevron={false} testId="link-company-cam" />
              ) : (
                <ListRow icon={Camera} title={<span className="font-normal text-ink-muted" data-testid="text-company-cam-missing">CompanyCam link not added yet</span>} />
              )}
              {coreId && <ListRow icon={Images} tone="info" title="Job photos" meta="Photos taken in ProTech OS" href={`~/projects/${coreId}?tab=photos`} testId="link-job-photos" />}
            </ul>
          </SectionBand>

          {/* Documents and manuals: floor plans and proposals for this job; product manuals for its equipment. */}
          <SectionBand title="Documents and manuals" testId="band-documents">
            <div className="space-y-3">
              <ProjectDocuments projectId={id || ""} />
              {manualsEnabled && (
                <ul className="-mx-4 divide-y divide-line border-t border-line md:mx-0 md:rounded-xl md:border">
                  <ListRow icon={BookOpen} tone="info" title="Product manuals" meta="Manuals for this job's equipment are on each item" href="/manuals" testId="link-product-manuals" />
                </ul>
              )}
            </div>
          </SectionBand>

          {/* Schedule: install days and crew from the job (changed on the job page). */}
          <SectionBand
            title="Schedule"
            action={coreId ? (
              <Button variant="ghost" size="sm" asChild><Link href={`~/projects/${coreId}`} data-testid="link-edit-schedule">Open job</Link></Button>
            ) : undefined}
            testId="band-schedule"
          >
            <dl className="space-y-2 text-[15px] leading-[22px]">
              <div className="flex justify-between gap-3">
                <dt className="text-ink-muted">Install</dt>
                <dd className="text-right text-ink" data-testid="text-job-install-dates">
                  {life?.schedule.installStart
                    ? `${longDate(life.schedule.installStart)}${life.schedule.installEnd && life.schedule.installEnd !== life.schedule.installStart ? ` to ${longDate(life.schedule.installEnd)}` : ""}`
                    : "Not scheduled"}
                </dd>
              </div>
              {life && (
                <div className="flex justify-between gap-3">
                  <dt className="text-ink-muted">Crew</dt>
                  <dd className="text-right text-ink" data-testid="text-job-crew">{life.schedule.crew.length ? life.schedule.crew.map((c) => c.name).join(", ") : "Nobody assigned"}</dd>
                </div>
              )}
              {project.projectDate && (
                <div className="flex justify-between gap-3">
                  <dt className="text-ink-muted">Project date</dt>
                  <dd className="text-right text-ink">{longDate(project.projectDate)}</dd>
                </div>
              )}
              {life?.schedule.bookings.map((b) => (
                <div key={b.id} className="flex justify-between gap-3">
                  <dt className="min-w-0 truncate text-ink-muted">{b.title}</dt>
                  <dd className="shrink-0 text-right text-ink">{longDate(b.startsAt)}</dd>
                </div>
              ))}
            </dl>
            {!coreId && <p className="mt-2 text-small text-ink-muted">Link this list to its job (under History) to see the install days and crew.</p>}
          </SectionBand>

          {/* History: which job this list belongs to, how it compares with D-Tools, and when it changed. */}
          <SectionBand title="History" testId="band-history">
            <div className="space-y-3">
              <JobLink module="projects" recordId={project.id} />
              <DToolsDiffPanel projectId={project.id} linked={!!(project.dtoolsProjectId || project.coreProjectId)} />
              <dl className="space-y-1 text-small">
                {project.createdAt && <div className="flex justify-between gap-3"><dt className="text-ink-muted">Created</dt><dd className="text-ink">{longDate(String(project.createdAt))}</dd></div>}
                {project.updatedAt && <div className="flex justify-between gap-3"><dt className="text-ink-muted">Last changed</dt><dd className="text-ink">{longDate(String(project.updatedAt))}</dd></div>}
                {project.dtoolsLastSyncAt && <div className="flex justify-between gap-3"><dt className="text-ink-muted">D-Tools sync</dt><dd className="text-ink">{longDate(String(project.dtoolsLastSyncAt))}</dd></div>}
                {project.calendarLastSyncAt && <div className="flex justify-between gap-3"><dt className="text-ink-muted">Calendar check</dt><dd className="text-ink">{longDate(String(project.calendarLastSyncAt))}</dd></div>}
              </dl>
            </div>
          </SectionBand>
        </BandStack>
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
      {showFloatingBar && itemView === "system" && createPortal(
        <div className={`fixed left-1/2 -translate-x-1/2 z-[9999] flex flex-col items-center gap-2 transition-all duration-300 ease-out ${isBarActive ? "bottom-[calc(1rem+var(--shell-bottom-inset))] md:bottom-10 opacity-100" : "-bottom-20 opacity-0"}`}>
          {/* Secondary bulk action bubbles */}
          <div className={`flex items-center gap-1.5 px-2 transition-all duration-200 ease-out ${bulkMenuOpen ? "opacity-100 translate-y-0" : "opacity-0 translate-y-4 pointer-events-none"}`}>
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
            className="flex items-center gap-2 px-4 py-2.5 bg-card rounded-full shadow-xl border justify-center"
            data-testid="floating-action-bar"
          >
            <span className="text-sm font-medium min-w-[24px] text-center" data-testid="text-selected-count">
              {selectedItems.size}
            </span>
            <div className="h-4 w-px bg-border" />
            <Button
              variant="destructive"
              size="sm"
              className="rounded-full"
              onClick={() => setShowDeleteDialog(true)}
              disabled={selectedItems.size === 0 || deleteItemsMutation.isPending}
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
              <Pencil className="h-4 w-4 mr-1 shrink-0" />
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

      {/* Phones: the search and Edit button, docked just above the tab bar (D-45) instead of floating over it.
          Hidden while editing, viewing or adding an item. */}
      {!isEditMode && !selectedItemId && !isCreatingItem && createPortal(
        <div
          className="fixed inset-x-0 z-30 flex items-center gap-2 border-t border-line bg-surface/95 px-4 py-2 backdrop-blur md:hidden"
          style={{ bottom: "var(--shell-bottom-inset)", paddingLeft: "max(16px, env(safe-area-inset-left))", paddingRight: "max(16px, env(safe-area-inset-right))" }}
          data-testid="bar-job-search"
        >
          <div className="relative min-w-0 flex-1">
            <Search className="pointer-events-none absolute left-3 top-1/2 z-10 h-4 w-4 -translate-y-1/2 text-ink-muted" aria-hidden="true" />
            <Input
              type="search"
              placeholder="Search equipment"
              aria-label="Search equipment"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="h-11 pl-9 text-base"
              data-testid="input-search-items-mobile"
            />
          </div>
          {itemView === "system" && (
            <Button
              variant="secondary"
              className="size-11 shrink-0 p-0"
              aria-label="Edit items"
              onClick={() => setIsEditMode(true)}
              data-testid="button-toggle-edit-mode"
            >
              <Pencil className="!size-5" />
            </Button>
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
