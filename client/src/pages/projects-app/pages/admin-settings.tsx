import { EditIcon } from "@/components/ds/edit-icon";
import { useEffect, useState } from "react";
import { Link, useLocation, useSearch } from "wouter";
import { useQuery, useMutation } from "@tanstack/react-query";
import {
  Activity, ArrowDown, ArrowUp, BookOpen, Building2, ChevronLeft, ChevronRight, FolderTree, History,
  ListChecks, Loader2, Lock, MapPin, Monitor, Package, Plus, Settings2, Trash2, UserCheck, type LucideIcon,
} from "lucide-react";
import { useIsPhone } from "@/components/ds/use-phone";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Switch } from "@/components/ui/switch";
import { Skeleton } from "@/components/ui/skeleton";
import { scrollPageTop } from "@/lib/scroll-page";
import { queryClient as osClient } from "@/lib/queryClient";
import type { AuthState } from "@/lib/types";
import { Label } from "@/components/ui/label";
import type { DropdownOption, DropdownType } from "@shared/schema/projects";
import { apiRequest, queryClient } from "@/pages/projects-app/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import { useAuth } from "@/pages/projects-app/hooks/use-auth";
import { STATUS_COLOR_PRESETS, COLOR_CSS_MAP } from "@/pages/projects-app/lib/status-colors";
import { useFeatureSettings, useFeatureSettingsMutation } from "@/pages/projects-app/hooks/use-feature-settings";
import { FEATURE_DEFINITIONS } from "@shared/projects/feature-settings";
import type { FeatureId } from "@shared/projects/feature-settings";

const dropdownCategories: { type: DropdownType; label: string; icon: LucideIcon; description: string }[] = [
  { type: "pickup_location", label: "Pickup Locations", icon: MapPin, description: "Where items can be picked up" },
  { type: "status", label: "Statuses", icon: Activity, description: "Item order and shipping statuses" },
  { type: "system", label: "Systems", icon: Monitor, description: "System types for items" },
  { type: "item_type", label: "Item Types", icon: Package, description: "Types of materials" },
  { type: "vendor", label: "Vendors", icon: Building2, description: "Equipment suppliers" },
  { type: "category", label: "Categories", icon: FolderTree, description: "Item categories" },
  { type: "who_supplies", label: "Who Supplies", icon: UserCheck, description: "Who provides the item" },
];

const sections = [
  { id: "jobs", label: "Job defaults", icon: Settings2, hint: "Calendar, scope and technician checklists" },
  { id: "materials", label: "Materials and tracking", icon: Package, hint: "Inventory, stock deductions and Package Track" },
  { id: "documents", label: "Documents and manuals", icon: BookOpen, hint: "Files, library, reports and exports" },
  { id: "lists", label: "Lists", icon: ListChecks, hint: "Statuses, vendors and other dropdowns" },
] as const;
type Section = (typeof sections)[number]["id"];

type VisibleFeature = Exclude<FeatureId, "dtools" | "dtools_auto_import">;
const featureGroups: Record<Exclude<Section, "lists">, VisibleFeature[]> = {
  jobs: ["calendar_sync", "ai_scope_formatting", "ai_checklist"],
  materials: ["inventory_app", "inventory_webhook", "package_tracker_app", "package_sync", "external_app_links"],
  documents: ["project_documents", "manuals", "manual_uploads", "manual_matching", "ai_manual_matching", "reports", "exports"],
};

// Presentation only. Feature IDs, saved preferences and server dependencies remain unchanged.
const descriptions: Record<VisibleFeature, [string, string]> = {
  calendar_sync: ["Look up clients in Calendar", "Read contact details from events in the company’s selected calendars."],
  ai_scope_formatting: ["Format scope of work", "Apply formatting rules while preserving the original wording."],
  ai_checklist: ["AI technician checklists", "Use Claude to turn the scope of work into a checklist."],
  inventory_app: ["Inventory connection", "Show reservation notes on project items and allow stock deductions."],
  inventory_webhook: ["Automatic stock deductions", "Deduct stock when an Inventory item moves to Van or Onsite, or is marked installed. Returning it to Inventory can restore stock."],
  package_tracker_app: ["Package Track connection", "Allow package lookups and links from project items."],
  package_sync: ["Sync package tracking", "Advance matched items to Ordered, In Transit or NextFab based on package updates and status order."],
  external_app_links: ["Open in Package Track", "Show a shortcut from an item to its tracking number in Package Track."],
  project_documents: ["Project documents", "Attach and manage files on individual projects."],
  manuals: ["Product manuals", "Open the manual library and linked manuals on items."],
  manual_uploads: ["Manage manuals", "Allow authorized users to upload, edit and remove manuals."],
  manual_matching: ["Match manuals to items", "Match imported items automatically and manage manual links."],
  ai_manual_matching: ["AI manual matching", "Identify and name manuals with Claude. Requires the D-Tools product library."],
  reports: ["Reports", "Show the project cost and status reports page."],
  exports: ["Exports", "Download project data as Excel or CSV files."],
};

export default function AdminSettings() {
  const phone = useIsPhone();
  const search = useSearch();
  const [, navigate] = useLocation();
  const section = new URLSearchParams(search).get("section");
  const active = sections.find((s) => s.id === section) ?? (phone ? undefined : sections[0]);
  const { user } = useAuth();
  const canManage = user?.role?.toLowerCase() === "admin";
  // Projects has its own query client and role names. Shared OS links require the shell's permissions.
  const { data } = useQuery<AuthState>({ queryKey: ["/api/auth/state"] }, osClient);
  const osAdmin = !!data?.user?.isAdmin;
  const jobAccess = (data?.user?.access.crm ?? "none") !== "none" && (osAdmin || canManage);
  useEffect(() => { scrollPageTop("instant"); }, [section]);

  return (
    <div className="mx-auto max-w-5xl space-y-3 p-4 sm:p-6">
      {phone && active && (
        <Button variant="ghost" size="sm" className="-ml-2 gap-1" onClick={() => navigate("/settings", { replace: true })}>
          <ChevronLeft className="size-4" /> Projects settings
        </Button>
      )}
      <h1 className="font-heading text-xl font-semibold tracking-tight" data-testid="text-page-title">
        {phone && active ? active.label : "Projects settings"}
      </h1>
      <div className="grid items-start gap-4 md:grid-cols-[15rem_minmax(0,1fr)]">
        {(!phone || !active) && (
          <div className="space-y-3">
            <nav aria-label="Projects settings" className="divide-y overflow-hidden rounded-xl border bg-card">
              {sections.map(({ id, label, hint, icon: Icon }) => (
                <Link key={id} href={`/settings?section=${id}`} data-testid={id === "lists" ? "tab-dropdowns" : `tab-${id}`}
                  aria-current={active?.id === id ? "page" : undefined}
                  className="flex items-center gap-3 px-3 py-3 hover:bg-muted aria-[current=page]:bg-accent">
                  <Icon className="size-4 shrink-0 text-primary" />
                  <span className="min-w-0 flex-1 text-sm font-medium">{label}
                    <span className="mt-0.5 block text-xs font-normal text-muted-foreground">{hint}</span>
                  </span>
                  <ChevronRight className="size-4 shrink-0 text-muted-foreground" />
                </Link>
              ))}
            </nav>
            <h2 className="mt-4 text-sm font-medium">Account and administration</h2>
            <div className="divide-y rounded-xl border bg-card text-sm">
              <Link className="flex items-center gap-3 px-3 py-3" href="~/account"><UserCheck className="size-4" />My account <span className="ml-auto text-xs text-muted-foreground">ProTech OS</span></Link>
              {osAdmin && <Link className="flex items-center gap-3 px-3 py-3" href="~/admin/tokens"><Lock className="size-4" />OS bot tokens</Link>}
              {canManage && <Link className="flex items-center gap-3 px-3 py-3" href="/admin/audit"><History className="size-4" />Projects audit history</Link>}
            </div>
          </div>
        )}
        {active && (
          <section className="min-w-0 space-y-3" aria-label={active.label}>
            {!phone && <h2 className="text-lg font-semibold">{active.label}</h2>}
            {active.id === "jobs" && jobAccess && (
              <Link href="~/job-settings" className="flex items-center justify-between gap-2 rounded-xl border bg-card p-3 text-sm font-medium">
                <span>Shared job settings<span className="block text-xs font-normal text-muted-foreground">Client messages and van checklist · Clients and Projects</span></span>
                <ChevronRight className="size-4 shrink-0" />
              </Link>
            )}
            {active.id === "lists"
              ? <ProjectLists canManage={canManage} canAdd={canManage || user?.role?.toLowerCase() === "manager"} />
              : <ProjectFeatures section={active.id} canManage={canManage} osAdmin={osAdmin} />}
          </section>
        )}
      </div>
    </div>
  );
}

type ProviderInfo = { items: Array<{ key: string; calendars?: string[]; plaud?: { claude?: { source: string | null } } }> };

function ProjectFeatures({ section, canManage, osAdmin }: {
  section: Exclude<Section, "lists">; canManage: boolean; osAdmin: boolean;
}) {
  const { data, isLoading, isError, refetch } = useFeatureSettings();
  const mutation = useFeatureSettingsMutation();
  const { data: providers } = useQuery<ProviderInfo>({
    queryKey: ["/api/admin/integrations"], staleTime: 0, enabled: osAdmin && section !== "materials",
  }, osClient);
  const claude = osAdmin ? providers?.items?.find(i => i.key === "plaud")?.plaud?.claude : undefined;
  const calendars = osAdmin ? providers?.items?.find(i => i.key === "google_calendar")?.calendars : undefined;
  if (isLoading) return <Skeleton className="h-36 rounded-xl" />;
  if (isError || !data?.features) return (
    <div role="alert" className="text-sm">Could not load project settings. <Button variant="outline" onClick={() => refetch()}>Retry</Button></div>
  );
  return (
    <>
      <p className="text-xs text-muted-foreground">Applies to everyone in Projects. {canManage ? "Changes save immediately." : "Only people with Projects manage access can change these settings."}</p>
      {mutation.isError && <p role="alert" className="text-sm text-destructive">Unable to save the change. Please try again.</p>}
      <div className="divide-y rounded-xl border bg-card">
        {featureGroups[section].map(id => {
          const [label, description] = descriptions[id];
          // The item drawer requires both switches, though the API stores the shortcut independently.
          const parent: FeatureId | undefined = FEATURE_DEFINITIONS.find(d => d.id === id)?.parent;
          const dependency = id === "external_app_links" ? "package_tracker_app" : parent === "dtools" ? undefined : parent;
          const parentOff = dependency && !data.features[dependency];
          const requested = data.requestedFeatures?.[id] ?? data.features[id] ?? false;
          const usesClaude = id === "ai_manual_matching" || id === "ai_checklist";
          const blocked = parentOff && dependency ? descriptions[dependency][0]
            : id === "ai_manual_matching" && !data.features.dtools ? "D-Tools product library"
            : usesClaude && claude && !claude.source ? "Claude key"
            : id === "calendar_sync" && calendars?.length === 0 ? "Calendar selection" : null;
          const unverified = (usesClaude && !claude) || (id === "calendar_sync" && calendars === undefined) || id === "ai_manual_matching";
          const state = !requested ? "Off" : blocked || !data.features[id] ? "Saved on · Paused" : unverified ? "Saved on" : "On";
          const pending = mutation.isPending && mutation.variables?.id === id;
          return (
            <div key={id}>
              {id === "manuals" && <h3 className="px-3 pt-3 text-sm font-semibold">Manual library</h3>}
              {id === "reports" && <h3 className="px-3 pt-3 text-sm font-semibold">Reports and exports</h3>}
              <div className={dependency ? "flex items-start gap-3 py-3 pl-7 pr-3" : "flex items-start gap-3 p-3"}>
              <div className="min-w-0 flex-1 space-y-1">
                <Label htmlFor={`feature-toggle-${id}`} className="text-sm font-medium">{label}</Label>
                <p className="text-xs leading-4 text-muted-foreground">{description}</p>
                {usesClaude && <p className="text-xs text-muted-foreground">{!claude ? "Claude configuration unverified." : claude.source ? "Claude key configured." : "Claude key missing."}</p>}
                {id === "calendar_sync" && <p className="text-xs text-muted-foreground" data-testid="text-calendar-sync-managed">
                  {calendars ? `${calendars.length} calendar${calendars.length === 1 ? "" : "s"} shared with Projects.` : "Calendar connection unverified."}
                </p>}
                {osAdmin && (usesClaude || id === "calendar_sync") && (
                  <Link href={id === "calendar_sync" ? "~/admin/integrations?section=google_calendar" : "~/admin/integrations"} className="inline-flex items-center text-xs font-medium text-primary underline">
                    {id === "calendar_sync" ? "Manage shared calendars" : "OS integrations"}
                  </Link>
                )}
              </div>
              <div className="flex max-w-24 flex-col items-end gap-1 pt-0.5 text-right text-xs text-muted-foreground">
                {canManage && <Switch id={`feature-toggle-${id}`} checked={requested} aria-label={label}
                  aria-describedby={`feature-state-${id}`} data-testid={`switch-feature-${id}`}
                  onCheckedChange={enabled => mutation.mutate({ id, enabled })}
                  disabled={mutation.isPending || !!parentOff} />}
                <span id={`feature-state-${id}`} aria-live="polite">{pending ? "Saving…" : state}
                  {blocked && <span className="block text-amber-800 dark:text-amber-300">Requires {blocked}.</span>}
                </span>
              </div>
              </div>
            </div>
          );
        })}
      </div>
    </>
  );
}

function ProjectLists({ canManage, canAdd }: { canManage: boolean; canAdd: boolean }) {
  const { toast } = useToast();
  const [activeDropdownTab, setActiveDropdownTab] = useState<DropdownType>("pickup_location");
  const [editingOption, setEditingOption] = useState<DropdownOption | null>(null);
  const [newValue, setNewValue] = useState("");
  const [addDialogOpen, setAddDialogOpen] = useState(false);
  const { data: options, isLoading, isError, refetch } = useQuery<DropdownOption[]>({
    queryKey: ["/api/dropdown-options"],
  });

  const filteredOptions = options?.filter((opt) => opt.type === activeDropdownTab) || [];

  const createMutation = useMutation({
    mutationFn: async (data: { type: string; value: string }) => {
      return apiRequest("POST", "/api/dropdown-options", data);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/dropdown-options"] });
      toast({ title: "Option added", description: "The option has been added." });
      setNewValue("");
      setAddDialogOpen(false);
    },
    onError: () => {
      toast({ title: "Error", description: "Failed to add option", variant: "destructive" });
    },
  });

  const updateMutation = useMutation({
    mutationFn: async ({ id, updates }: { id: string; updates: Partial<DropdownOption> }) => {
      return apiRequest("PATCH", `/api/dropdown-options/${id}`, updates);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/dropdown-options"] });
      toast({ title: "Option updated", description: "The option has been updated." });
      setEditingOption(null);
    },
    onError: () => {
      toast({ title: "Error", description: "Failed to update option", variant: "destructive" });
    },
  });

  const deleteMutation = useMutation({
    mutationFn: async (id: string) => {
      return apiRequest("DELETE", `/api/dropdown-options/${id}`);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/dropdown-options"] });
      toast({ title: "Option deleted", description: "The option has been removed." });
    },
    onError: (error: Error) => {
      console.error("Delete error:", error);
      toast({ title: "Error", description: error.message || "Failed to delete option", variant: "destructive" });
    },
  });

  const reorderMutation = useMutation({
    mutationFn: async (items: { id: string; sortOrder: number }[]) => {
      return apiRequest("POST", "/api/dropdown-options/reorder", { items });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/dropdown-options"] });
    },
    onError: () => {
      toast({ title: "Error", description: "Failed to reorder options", variant: "destructive" });
    },
  });

  const handleMoveOption = (index: number, direction: "up" | "down") => {
    const sorted = [...filteredOptions];
    const swapIndex = direction === "up" ? index - 1 : index + 1;
    if (swapIndex < 0 || swapIndex >= sorted.length) return;
    [sorted[index], sorted[swapIndex]] = [sorted[swapIndex], sorted[index]];
    const items = sorted.map((opt, i) => ({ id: opt.id, sortOrder: i + 1 }));
    reorderMutation.mutate(items);
  };

  const handleAddOption = () => {
    if (!newValue.trim()) return;
    createMutation.mutate({ type: activeDropdownTab, value: newValue.trim() });
  };

  const handleToggleActive = (option: DropdownOption) => {
    updateMutation.mutate({ id: option.id, updates: { isActive: !(option.isActive ?? true) } });
  };

  const handleUpdateValue = () => {
    if (!editingOption || !editingOption.value.trim()) return;
    const updates: Partial<DropdownOption> = { value: editingOption.value };
    if (editingOption.type === "status") {
      updates.color = editingOption.color || null;
    }
    updateMutation.mutate({ id: editingOption.id, updates });
  };

  const activeCategory = dropdownCategories.find((c) => c.type === activeDropdownTab);


  const addStatuses = useMutation({
    mutationFn: async () => (await apiRequest("POST", "/api/dropdown-options/sop-statuses", {})).json(),
    onSuccess: ({ added }: { added: string[] }) => {
      queryClient.invalidateQueries({ queryKey: ["/api/dropdown-options"] });
      toast({ title: added.length ? `Added ${added.join(", ")}` : "Every SOP status is already on the list" });
    },
    onError: () => toast({ title: "Could not add missing statuses", variant: "destructive" }),
  });

  return (
    <div className="space-y-3">
      <p className="text-xs text-muted-foreground">
        Shared across Projects. {canManage ? "Edit the choices and their order." : canAdd ? "You can add choices. Other changes require Projects manage access." : "You have read-only access."}
      </p>
      <div className="grid grid-cols-2 gap-1.5 lg:grid-cols-3" aria-label="List categories" role="group">
        {dropdownCategories.map(({ type, label, icon: Icon }) => (
          <button type="button" key={type} onClick={() => setActiveDropdownTab(type)} aria-pressed={activeDropdownTab === type}
            data-testid={`tab-${type}`} className="flex min-h-10 items-center gap-2 rounded-lg border bg-card px-2 py-1 text-left text-xs font-medium aria-pressed:border-primary/50 aria-pressed:bg-accent aria-pressed:text-accent-foreground">
            <Icon className="size-4 shrink-0" />
            <span className="min-w-0 flex-1">{label}</span>
            <span className="tabular-nums text-muted-foreground">{options?.filter(o => o.type === type).length}</span>
          </button>
        ))}
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-sm font-semibold">{activeCategory?.label} {!isLoading && !isError && <span className="text-muted-foreground">· {filteredOptions.length}</span>}</h3>
          <p className="text-xs text-muted-foreground">{activeCategory?.description}</p>
        </div>
        {canAdd && <Button size="sm" onClick={() => setAddDialogOpen(true)} data-testid="button-add-option">
          <Plus className="size-4" /> Add option
        </Button>}
      </div>
      {activeDropdownTab === "status" && (
        <div className="space-y-1 text-xs leading-4 text-muted-foreground">
          <p>Automation only advances items from earlier to later statuses. Reordering this list changes which updates are allowed. Staples appears as NextFab.</p>
          {canManage && <Button variant="outline" size="sm" data-testid="button-add-sop-statuses"
            disabled={addStatuses.isPending} onClick={() => addStatuses.mutate()}>Add missing SOP statuses</Button>}
        </div>
      )}
      {isLoading ? <Skeleton className="h-32" /> : isError ? (
        <div role="alert">Could not load lists. <Button variant="outline" onClick={() => refetch()}>Retry</Button></div>
      ) : filteredOptions.length === 0 ? (
        <p className="p-4 text-center text-sm text-muted-foreground">No options yet.</p>
      ) : (
        <ul className="divide-y rounded-xl border bg-card">
          {filteredOptions.map((option, index) => (
            <li key={option.id} data-testid={`row-option-${option.id}`} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2">
              <span className="flex min-w-0 flex-1 basis-36 items-center gap-2 text-sm font-medium [overflow-wrap:anywhere]">
                {option.type === "status" && option.color && COLOR_CSS_MAP[option.color] &&
                  <span className={`size-3 shrink-0 rounded-full ${COLOR_CSS_MAP[option.color].swatch}`} />}
                {option.value}
              </span>
              {canManage ? (
                <div className="flex items-center gap-1">
                  <Switch checked={option.isActive ?? true} aria-label={`Active · ${option.value}`} disabled={updateMutation.isPending}
                    onCheckedChange={() => handleToggleActive(option)} data-testid={`switch-active-${option.id}`} />
                  {(["up", "down"] as const).map((direction) => (
                    <Button variant="ghost" size="icon" key={direction} aria-label={`Move ${option.value} ${direction}`}
                      disabled={reorderMutation.isPending || (direction === "up" ? index === 0 : index === filteredOptions.length - 1)}
                      onClick={() => handleMoveOption(index, direction)} data-testid={`button-move-${direction}-${option.id}`}>
                      {direction === "up" ? <ArrowUp className="size-4" /> : <ArrowDown className="size-4" />}
                    </Button>
                  ))}
                  <Button variant="ghost" size="icon" aria-label={`Edit ${option.value}`}
                    onClick={() => setEditingOption(option)} data-testid={`button-edit-${option.id}`}><EditIcon /></Button>
                  <Button variant="ghost" size="icon" aria-label={`Delete ${option.value}`} disabled={deleteMutation.isPending}
                    onClick={() => { if (window.confirm(`Delete “${option.value}” from this list?`)) deleteMutation.mutate(option.id); }}
                    data-testid={`button-delete-${option.id}`}><Trash2 className="size-4 text-destructive" /></Button>
                </div>
              ) : <span className="text-xs text-muted-foreground">{option.isActive === false ? "Inactive" : "Active"}</span>}
            </li>
          ))}
        </ul>
      )}
      <Dialog open={canAdd && addDialogOpen} onOpenChange={setAddDialogOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Add option</DialogTitle>
            <DialogDescription>
              Add a new option to the {activeCategory?.label?.toLowerCase()} list.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4 py-4">
            <Input
              placeholder={`Enter ${activeCategory?.label?.slice(0, -1).toLowerCase()} name`}
              value={newValue}
              onChange={(e) => setNewValue(e.target.value)}
              data-testid="input-new-option-value"
            />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setAddDialogOpen(false)}>
              Cancel
            </Button>
            <Button 
              onClick={handleAddOption} 
              disabled={createMutation.isPending || !newValue.trim()}
              data-testid="button-confirm-add-option"
            >
              {createMutation.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              Add Option
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={canManage && !!editingOption} onOpenChange={() => setEditingOption(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Edit Option</DialogTitle>
            <DialogDescription>
              Update the option value{editingOption?.type === "status" ? " and badge color" : ""}.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4 py-4">
            <div className="space-y-2">
              <Label>Value</Label>
              <Input
                placeholder="Option value"
                value={editingOption?.value || ""}
                onChange={(e) => setEditingOption(editingOption ? { ...editingOption, value: e.target.value } : null)}
                data-testid="input-edit-option-value"
              />
            </div>
            {editingOption?.type === "status" && (
              <div className="space-y-2">
                <Label>Badge Color</Label>
                <div className="flex items-center gap-2 mb-2">
                  {editingOption.color && COLOR_CSS_MAP[editingOption.color] ? (
                    <Badge variant="secondary" className={`${COLOR_CSS_MAP[editingOption.color].bg} ${COLOR_CSS_MAP[editingOption.color].text}`}>
                      {editingOption.value || "Preview"}
                    </Badge>
                  ) : (
                    <span className="text-sm text-muted-foreground">Default (auto)</span>
                  )}
                </div>
                <div className="grid grid-cols-5 gap-1.5 sm:grid-cols-8">
                  {STATUS_COLOR_PRESETS.map((preset) => (
                    <button
                      key={preset.value}
                      type="button"
                      onClick={() => setEditingOption(editingOption ? { ...editingOption, color: preset.value } : null)}
                      className={`size-9 rounded-md ${COLOR_CSS_MAP[preset.value]?.swatch || "bg-gray-500"} transition-all ${
                        editingOption.color === preset.value ? "ring-2 ring-offset-2 ring-primary ring-offset-background" : "hover:scale-110"
                      }`}
                      title={preset.name}
                      data-testid={`color-swatch-${preset.value}`}
                    />
                  ))}
                </div>
                {editingOption.color && (
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => setEditingOption(editingOption ? { ...editingOption, color: null } : null)}
                    className="text-muted-foreground mt-1"
                    data-testid="button-clear-color"
                  >
                    Reset to default
                  </Button>
                )}
              </div>
            )}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setEditingOption(null)}>
              Cancel
            </Button>
            <Button 
              onClick={handleUpdateValue} 
              disabled={updateMutation.isPending || !editingOption?.value.trim()}
              data-testid="button-confirm-edit-option"
            >
              {updateMutation.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              Save Changes
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
