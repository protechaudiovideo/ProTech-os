import { projectDateLabel, projectDisplayName, projectScope } from '@shared/project-display';
import { SearchAddButton } from '@/components/ds/search-dock';
import { LayoutRow } from '@/components/ui/layout-stack';
import { listSurface, rowDividers, rowTitle } from '@/components/ui/collection-styles';
import { PageTools } from '@/shell/PageTools';
import { PageHeader } from '@/components/page-chrome';
import { LoadError } from '@/components/load-error';
import { Link } from "wouter";
import { AlphabetIndex, compareNames } from "@/components/alphabet-index";
import { projectPaths } from "@/pages/projects-app/lib/project-urls";
import { useQuery, useMutation } from "@tanstack/react-query";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { Segmented, StatusBadge, type StatusTone, useIsPhone } from "@/components/ds";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { 
  Search, 
  FolderKanban,
  ArrowDownAZ,
  CalendarClock,
  LayoutGrid,
  List,
  MoreHorizontal,
  Copy,
  FileDown,
  Trash2,
  Check,
  RotateCcw,
} from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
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
import { useMemo, useState } from "react";
import type { ProjectWithStats } from "@shared/schema/projects";
import { CreateProjectDialog } from "@/pages/projects-app/components/create-project-dialog";
import { apiRequest, queryClient } from "@/pages/projects-app/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import { useAuth } from "@/pages/projects-app/hooks/use-auth";
import { useFeatureSettings } from "@/pages/projects-app/hooks/use-feature-settings";

const views = [
  { id: "list", label: "List view", Icon: List },
  { id: "tile", label: "Tile view", Icon: LayoutGrid },
] as const;
const sorts = [
  { id: "alphabetical", label: "Alphabetical", Icon: ArrowDownAZ },
  { id: "recent", label: "Most recent", Icon: CalendarClock },
] as const;

function useProjectPreference(key: string) {
  const [value, setValue] = useState(() => {
    try {
      return localStorage.getItem(key);
    } catch {
      return null;
    }
  });
  function change(next: string) {
    setValue(next);
    try {
      localStorage.setItem(key, next);
    } catch {
      // Keep the selected view for this session when browser storage is unavailable.
    }
  }
  return [value, change] as const;
}

function clientTitle(project: ProjectWithStats) {
  return project.displayClientName?.trim() || project.clientName?.trim() || project.commercialName?.trim() || projectScope(project.name) || "Unnamed project";
}

// The same client can have several open scopes at a single site. Resolve
// collisions before search so the label doesn't change as the user types.
function projectLabels(projects: ProjectWithStats[]) {
  const labels = new Map<string, string>();
  const groups = new Map<string, ProjectWithStats[]>();
  for (const project of projects) {
    const label = projectDisplayName(project);
    const title = clientTitle(project);
    labels.set(project.id, compareNames(title, label) === 0 ? '' : label);
    const key = [project.status === 'Complete', title, label, project.displaySiteAddress?.trim()].join('|').toLowerCase();
    const group = groups.get(key) ?? [];
    group.push(project);
    groups.set(key, group);
  }
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    group.sort((a, b) => String(a.createdAt ?? '').localeCompare(String(b.createdAt ?? '')) || a.id.localeCompare(b.id));
    for (const project of group) {
      const label = labels.get(project.id) ?? '';
      const date = projectDateLabel(project);
      const peers = group.filter(p => projectDateLabel(p) === date);
      const order = peers.length > 1 ? `Project ${peers.indexOf(project) + 1}` : '';
      labels.set(project.id, [label, !label.includes(date) && date, order].filter(Boolean).join(' · '));
    }
  }
  return labels;
}

function lastUpdate(project: ProjectWithStats) {
  for (const date of [project.updatedAt, project.createdAt]) {
    if (date == null) continue;
    const time = new Date(date).getTime();
    if (Number.isFinite(time)) return time;
  }
  return -Infinity;
}

export default function Dashboard() {
  const { canEditProjects: canEdit } = useAuth();
  const isMobile = useIsPhone();
  const [preference, changeView] = useProjectPreference("projects:view");
  const view = preference === "list" || preference === "tile" ? preference : (isMobile ? "list" : "tile");
  const tiled = view === "tile";
  const tileGrid = "grid grid-cols-2 gap-2 sm:gap-4 lg:grid-cols-3";
  const [sortPreference, changeSort] = useProjectPreference("projects:sort");
  const sort = sorts.find(option => option.id === sortPreference) ?? sorts[0];
  const recent = sort.id === "recent";

  const [searchQuery, setSearchQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<"Active" | "Complete">("Active");
  const [createDialogOpen, setCreateDialogOpen] = useState(false);

  const { data: projects, isLoading, error, refetch } = useQuery<ProjectWithStats[]>({
    queryKey: ["/api/projects"],
  });
  const { features, isLoading: featureSettingsLoading } = useFeatureSettings();
  const exportsEnabled = Boolean(features?.exports);

  // Resolve duplicate slugs against all projects, including those hidden by the current filters.
  const paths = useMemo(() => projectPaths(projects ?? []), [projects]);
  const labels = useMemo(() => projectLabels(projects ?? []), [projects]);
  const filteredProjects = useMemo(() => {
    const query = searchQuery.trim().toLowerCase();
    return (projects ?? []).filter((project) =>
      (statusFilter === "Active" ? project.status !== "Complete" : project.status === "Complete") &&
      [project.name, project.clientName, project.displayClientName, project.commercialName, project.dtoolsProjectNumber, project.displaySiteAddress, labels.get(project.id)]
        .some(value => value?.toLowerCase().includes(query))
    ).sort((a, b) => {
      if (recent) {
        const difference = lastUpdate(b) - lastUpdate(a);
        if (difference) return difference;
      }
      return compareNames(clientTitle(a), clientTitle(b)) || compareNames(a.name, b.name);
    });
  }, [projects, labels, searchQuery, statusFilter, recent]);

  return (
    <div className="min-h-full w-full">
      <div className="w-full min-w-0 px-4 pt-3 pb-4 sm:p-6 max-w-7xl mx-auto space-y-3 sm:space-y-6 box-border overflow-x-hidden">
        <PageHeader title="Overview" />
        <PageTools search={
          <div className="relative flex-1 min-w-0 sm:max-w-sm">
            <Search className="pointer-events-none absolute z-10 left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              aria-label="Search projects"
              placeholder={isMobile ? "Search" : "Search projects..."}
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              leadingIconInset
              data-testid="input-search-projects"
            />
          </div>
        } action={canEdit &&
          <SearchAddButton label="New Project" onClick={() => setCreateDialogOpen(true)} data-testid="button-new-project" />
        } />
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Tabs value={statusFilter} onValueChange={(v) => setStatusFilter(v as "Active" | "Complete")}>
              <TabsList>
                <TabsTrigger value="Active" data-testid="tab-active">Active</TabsTrigger>
                <TabsTrigger value="Complete" data-testid="tab-complete">Completed</TabsTrigger>
              </TabsList>
            </Tabs>
            <LayoutRow wrap={false}>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    size={isMobile ? "lg" : "default"}
                    iconOnly={isMobile ? "always" : undefined}
                    variant="outline"
                    aria-label={`Sort projects by ${sort.label}`}
                    title={`Sort projects by ${sort.label}`}
                    data-testid="button-project-sort"
                  >
                    <sort.Icon aria-hidden />
                    {!isMobile && <span>{sort.label}</span>}
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuLabel>Sort projects</DropdownMenuLabel>
                  <DropdownMenuRadioGroup value={sort.id} onValueChange={changeSort}>
                    {sorts.map(({ id, label, Icon }) => (
                      <DropdownMenuRadioItem key={id} value={id}>
                        <Icon aria-hidden />
                        {label}
                      </DropdownMenuRadioItem>
                    ))}
                  </DropdownMenuRadioGroup>
                </DropdownMenuContent>
              </DropdownMenu>
              <Segmented
                aria-label="Project view"
                size="icon"
                fill={false}
                value={view}
                onChange={changeView}
                options={views.map(({ id, label, Icon }) => ({
                  value: id,
                  ariaLabel: label,
                  label: <Icon aria-hidden />,
                  testId: `button-projects-${id}-view`,
                }))}
              />
            </LayoutRow>
          </div>

          {error ? <LoadError label="projects" error={error} retry={() => void refetch()} /> : isLoading ? (
            <div className={tiled ? tileGrid : "grid gap-2"}>
              {[1, 2, 3, 4, 5, 6].map((i) => (
                <Card key={i}>
                  <CardContent className="space-y-2 p-3">
                    <Skeleton className="h-5 w-3/4" />
                    <Skeleton className="h-4 w-1/2" />
                    {tiled && <Skeleton className="h-12 w-full" />}
                  </CardContent>
                </Card>
              ))}
            </div>
          ) : filteredProjects.length === 0 ? (
            <Card>
              <CardContent className="flex flex-col items-center justify-center py-6 text-center">
                <FolderKanban className="h-4 w-4 text-muted-foreground mb-2" />
                <h3 className="text-sm font-semibold mb-1">
                  {statusFilter === "Active" ? "No active projects" : "No completed projects"}
                </h3>
                {(canEdit || searchQuery) && (
                  <p className="text-sm text-muted-foreground mb-3">
                    {searchQuery
                      ? "Try adjusting your search"
                      : statusFilter === "Active"
                        ? "Get started by creating your first project"
                        : "Mark projects as complete to see them here"}
                  </p>
                )}
              </CardContent>
            </Card>
          ) : (
            <AlphabetIndex names={recent ? [] : filteredProjects.map(clientTitle)}>
              <div data-testid="project-results" data-view={view} className={tiled ? tileGrid : cn(listSurface, rowDividers)}>
                {filteredProjects.map((project, i) => (
                  <ProjectCard
                    key={project.id}
                    project={project}
                    canEdit={canEdit}
                    label={labels.get(project.id)}
                    index={i}
                    tiled={tiled}
                    href={paths.get(project.id)!}
                    exportsEnabled={!featureSettingsLoading && exportsEnabled}
                  />
                ))}
              </div>
            </AlphabetIndex>
          )}
        </div>
      </div>

      {canEdit && <CreateProjectDialog open={createDialogOpen} onOpenChange={setCreateDialogOpen} />}
    </div>
  );
}

function ProjectCard({ project, canEdit, label, index, href, exportsEnabled, tiled }: { project: ProjectWithStats; canEdit: boolean; label?: string; index: number; href: string; exportsEnabled: boolean; tiled: boolean }) {
  const title = clientTitle(project);
  const business = project.commercialName?.trim();
  const site = project.displaySiteAddress?.trim();
  const context = [label, business && compareNames(title, business) !== 0 && business, site].filter(Boolean).join(" · ");
  const { toast } = useToast();
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);
  
  // Quiet design-system tones (component-Badge.md): in progress blue, done green, waiting amber, inactive grey.
  const statusTones: Record<string, StatusTone> = {
    Active: "info",
    Complete: "ok",
    "On Hold": "warn",
    Archived: "neutral",
  };

  const markCompleteMutation = useMutation({
    mutationFn: async () => {
      const response = await apiRequest("PATCH", `/api/projects/${project.id}`, {
        status: "Complete",
      });
      return response.json();
    },
    retry: (failureCount, error) => {
      const isHttpError = error instanceof Error && /^\d{3}:/.test(error.message);
      return failureCount < 1 && !isHttpError;
    },
    retryDelay: 500,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/projects"] });
      toast({
        title: "Project marked complete",
        description: `"${project.name}" has been marked as complete`,
      });
    },
    onError: () => {
      toast({
        title: "Failed to mark complete",
        description: "There was an error updating the project",
        variant: "destructive",
      });
    },
  });

  const markActiveMutation = useMutation({
    mutationFn: async () => {
      const response = await apiRequest("PATCH", `/api/projects/${project.id}`, {
        status: "Active",
      });
      return response.json();
    },
    retry: (failureCount, error) => {
      const isHttpError = error instanceof Error && /^\d{3}:/.test(error.message);
      return failureCount < 1 && !isHttpError;
    },
    retryDelay: 500,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/projects"] });
      toast({
        title: "Project marked active",
        description: `"${project.name}" has been marked as active`,
      });
    },
    onError: () => {
      toast({
        title: "Failed to mark active",
        description: "There was an error updating the project",
        variant: "destructive",
      });
    },
  });

  const duplicateMutation = useMutation({
    mutationFn: async () => {
      const response = await apiRequest("POST", `/api/projects/${project.id}/duplicate`, {
        newName: `${project.name} (Copy)`,
      });
      return response.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/projects"] });
      toast({
        title: "Project duplicated",
        description: `Created a copy of "${project.name}"`,
      });
    },
    onError: () => {
      toast({
        title: "Failed to duplicate",
        description: "There was an error duplicating the project",
        variant: "destructive",
      });
    },
  });

  const deleteMutation = useMutation({
    mutationFn: async () => {
      await apiRequest("DELETE", `/api/projects/${project.id}`);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/projects"] });
      toast({
        title: "Project deleted",
        description: `"${project.name}" has been deleted`,
      });
    },
    onError: () => {
      toast({
        title: "Failed to delete",
        description: "There was an error deleting the project",
        variant: "destructive",
      });
    },
  });

  const handleExport = () => {
    if (!exportsEnabled) return;
    window.open(`/api/projects/projects/${project.id}/export/excel`, "_blank");
  };

  const handleConfirmDelete = () => {
    deleteMutation.mutate();
    setDeleteDialogOpen(false);
  };

  return (
    <>
      <div className="relative min-w-0" data-alpha-index={index}>
        <Link href={href} className="block h-full rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
          <Card
            variant={tiled ? "standard" : "quiet"}
            className={cn(
              "flex h-full min-w-0 flex-col overflow-hidden transition-colors hover:bg-muted/50 active:bg-muted/70",
              !tiled && "md:flex-row md:items-center",
            )}
            data-testid={`card-project-${project.id}`}
          >
            <CardHeader className={cn(
              "flex-1 min-w-0 space-y-0 px-3 pb-0 sm:px-4",
              tiled ? "flex-col-reverse justify-end gap-2 pt-3 max-[360px]:px-2" : "flex-row items-start gap-2 pt-2 pr-11 sm:pr-12 md:items-center md:pb-2.5 md:pr-2 max-[360px]:grid max-[360px]:grid-cols-[minmax(0,1fr)_auto] max-[360px]:gap-y-0",
            )}>
              <div className={cn("min-w-0 flex-1", !tiled && "max-[360px]:contents")}>
                <CardTitle className={cn("line-clamp-2 break-words", rowTitle, tiled && "leading-snug")} title={title}>
                  {title}
                </CardTitle>
                {context && <CardDescription className={cn("break-words text-xs", !tiled && "max-[360px]:col-span-2")}>{context}</CardDescription>}
              </div>
              <StatusBadge className={cn("self-start md:self-auto w-fit", !tiled && "max-[360px]:col-start-2 max-[360px]:row-start-1", tiled && "max-[360px]:px-1.5 max-[360px]:text-[11px]")} tone={statusTones[project.status ?? ""] ?? "neutral"}>
                {project.status}
              </StatusBadge>
            </CardHeader>
            <CardContent className={cn(
              "flex flex-wrap items-center gap-x-2 gap-y-1.5 px-3 pb-2.5 text-xs text-muted-foreground sm:px-4 sm:pb-3",
              tiled ? "pt-3 max-[360px]:px-2 max-[360px]:gap-x-1" : "pt-1 max-md:flex-nowrap max-md:pb-2 md:w-64 md:py-3 md:pr-12",
            )}>
              <span className="shrink-0">Items <span className="font-medium tabular-nums text-foreground">{project.totalItems}</span></span>
              <span className={cn("ml-auto shrink-0", !tiled && "max-md:order-last")}>
                <span className={tiled ? "sr-only sm:not-sr-only" : "sr-only md:not-sr-only"}>Complete </span>
                <span className="font-medium tabular-nums text-foreground">{project.percentComplete}%</span>
              </span>
              <span className="h-1 w-full overflow-hidden rounded-full bg-muted" aria-hidden>
                <span className="block h-full rounded-full bg-primary" style={{ width: `${Math.min(100, Math.max(0, project.percentComplete ?? 0))}%` }} />
              </span>
            </CardContent>
          </Card>
        </Link>
        <DropdownMenu>
          <div className={cn("absolute right-0.5 top-0.5 sm:right-1 sm:top-1", !tiled && "md:top-1/2 md:-translate-y-1/2")}>
            <DropdownMenuTrigger asChild>
              <Button
                size="lg"
                variant="ghost"
                aria-label={`Actions for ${title}${project.displaySiteAddress ? `, ${site}` : ""}${label ? `, ${label}` : ""}`}
                iconOnly="always" tone="muted"
                data-testid={`button-project-menu-${project.id}`}
              >
                <MoreHorizontal className="h-4 w-4" />
              </Button>
            </DropdownMenuTrigger>
          </div>
          <DropdownMenuContent align="end">
            <DropdownMenuItem
              onSelect={handleExport}
              disabled={!exportsEnabled}
              title={exportsEnabled ? "Export project" : "Exports are disabled in Settings"}
              data-testid={`menu-export-${project.id}`}
            >
              <FileDown className="h-4 w-4 mr-2" />
              {exportsEnabled ? "Export" : "Export · Off in Settings"}
            </DropdownMenuItem>
            {canEdit && (
              <>
                <DropdownMenuItem
                  onSelect={() => duplicateMutation.mutate()}
                  disabled={duplicateMutation.isPending}
                  data-testid={`menu-duplicate-${project.id}`}
                >
                  <Copy className="h-4 w-4 mr-2" />
                  {duplicateMutation.isPending ? "Duplicating..." : "Duplicate"}
                </DropdownMenuItem>
                {project.status !== "Complete" && (
                  <DropdownMenuItem
                    onSelect={() => markCompleteMutation.mutate()}
                    disabled={markCompleteMutation.isPending}
                    data-testid={`menu-mark-complete-${project.id}`}
                  >
                    <Check className="h-4 w-4 mr-2" />
                    {markCompleteMutation.isPending ? "Updating..." : "Mark Complete"}
                  </DropdownMenuItem>
                )}
                {project.status === "Complete" && (
                  <DropdownMenuItem
                    onSelect={() => markActiveMutation.mutate()}
                    disabled={markActiveMutation.isPending}
                    data-testid={`menu-mark-active-${project.id}`}
                  >
                    <RotateCcw className="h-4 w-4 mr-2" />
                    {markActiveMutation.isPending ? "Updating..." : "Mark Active"}
                  </DropdownMenuItem>
                )}
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  onSelect={() => setDeleteDialogOpen(true)}
                  tone="destructive"
                  data-testid={`menu-delete-${project.id}`}
                >
                  <Trash2 className="h-4 w-4 mr-2" />
                  Delete
                </DropdownMenuItem>
              </>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      <AlertDialog open={canEdit && deleteDialogOpen} onOpenChange={setDeleteDialogOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete Project</AlertDialogTitle>
            <AlertDialogDescription>
              Are you sure you want to delete "{project.name}"? This will permanently remove the project and all its items. This action cannot be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={handleConfirmDelete}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              data-testid={`button-confirm-delete-${project.id}`}
            >
              {deleteMutation.isPending ? "Deleting..." : "Delete"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
