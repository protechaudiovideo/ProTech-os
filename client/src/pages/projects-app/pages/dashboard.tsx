import { LoadError } from '@/components/load-error';
import { Link } from "wouter";
import { AlphabetIndex, compareNames } from "@/components/alphabet-index";
import { projectPaths } from "@/pages/projects-app/lib/project-urls";
import { useQuery, useMutation } from "@tanstack/react-query";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { StatusBadge, type StatusTone, useIsPhone } from "@/components/ds";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { 
  Plus, 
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
  return project.displayClientName?.trim() || project.clientName?.trim() || project.commercialName?.trim() || project.name;
}

function projectLabels(projects: ProjectWithStats[]) {
  const labels = new Map<string, string>();
  const groups = new Map<string, ProjectWithStats[]>();
  for (const project of projects) {
    const key = clientTitle(project).trim().toLowerCase();
    const group = groups.get(key) ?? [];
    group.push(project);
    groups.set(key, group);
  }
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    for (const project of group) {
      const name = project.name.trim();
      const sameName = group.filter(other => compareNames(other.name.trim(), name) === 0);
      const number = project.dtoolsProjectNumber?.trim();
      const uniqueNumber = number && !sameName.some(other =>
        other.id !== project.id && other.dtoolsProjectNumber?.trim() === number);
      const reference = uniqueNumber ? number : project.id.slice(-8);
      const showName = name && compareNames(clientTitle(project), name) !== 0;
      labels.set(project.id, [
        showName && name,
        (!showName || sameName.length > 1) && `#${reference}`,
      ].filter(Boolean).join(" · "));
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
    const query = searchQuery.toLowerCase();
    return (projects ?? []).filter((project) =>
      (statusFilter === "Active" ? project.status !== "Complete" : project.status === "Complete") &&
      [project.name, project.clientName, project.displayClientName, project.commercialName]
        .some(value => value?.toLowerCase().includes(query))
    ).sort((a, b) => {
      if (recent) {
        const difference = lastUpdate(b) - lastUpdate(a);
        if (difference) return difference;
      }
      return compareNames(clientTitle(a), clientTitle(b)) || compareNames(a.name, b.name);
    });
  }, [projects, searchQuery, statusFilter, recent]);

  return (
    <div className="min-h-full w-full">
      <div className="w-full min-w-0 px-4 pt-3 pb-4 sm:p-6 max-w-7xl mx-auto space-y-3 sm:space-y-6 box-border overflow-x-hidden">
        <div className="grid grid-cols-[1fr_auto] items-center gap-x-2">
          <h1 className="font-heading text-xl font-semibold tracking-tight" data-testid="text-page-title">
            Projects
          </h1>
          <div className="flex items-center gap-2 sm:row-span-2">
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  size="icon"
                  variant="outline"
                  className="size-10 sm:h-9 sm:w-auto sm:gap-2 sm:px-3"
                  aria-label={`Sort projects by ${sort.label}`}
                  title={`Sort projects by ${sort.label}`}
                  data-testid="button-project-sort"
                >
                  <sort.Icon aria-hidden />
                  <span className="hidden sm:inline">{sort.label}</span>
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuLabel>Sort projects</DropdownMenuLabel>
                <DropdownMenuRadioGroup value={sort.id} onValueChange={changeSort}>
                  {sorts.map(({ id, label, Icon }) => (
                    <DropdownMenuRadioItem key={id} value={id} className="min-h-11 gap-2">
                      <Icon aria-hidden />
                      {label}
                    </DropdownMenuRadioItem>
                  ))}
                </DropdownMenuRadioGroup>
              </DropdownMenuContent>
            </DropdownMenu>
            <div role="group" aria-label="Project view" className="flex rounded-xl bg-muted p-0.5">
              {views.map(({ id, label, Icon }) => (
                <Button
                  key={id}
                  size="icon"
                  variant="ghost"
                  aria-label={label}
                  title={label}
                  aria-pressed={view === id}
                  data-testid={`button-projects-${id}-view`}
                  className={cn("size-10 sm:size-8", view === id ? "bg-surface text-ink shadow-sm" : "text-ink-muted")}
                  onClick={() => changeView(id)}
                >
                  <Icon aria-hidden />
                </Button>
              ))}
            </div>
            <Button size="icon" aria-label="New Project" onClick={() => setCreateDialogOpen(true)} className="size-10 sm:h-9 sm:w-auto sm:px-4 sm:gap-2" data-testid="button-new-project">
              <Plus className="h-4 w-4" />
              <span className="hidden sm:inline">New Project</span>
            </Button>
          </div>
          <p className="col-span-2 text-sm text-muted-foreground sm:col-span-1">
            Overview of your projects and materials
          </p>
        </div>

        <div className="space-y-3">
          <div className="flex items-center gap-2 sm:justify-between">
            <div className="relative flex-1 min-w-0 sm:max-w-sm">
              <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
              <Input
                aria-label="Search projects"
                placeholder={isMobile ? "Search" : "Search projects..."}
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="pl-9 h-9"
                data-testid="input-search-projects"
              />
            </div>
            <Tabs value={statusFilter} onValueChange={(v) => setStatusFilter(v as "Active" | "Complete")}>
              <TabsList>
                <TabsTrigger value="Active" data-testid="tab-active">Active</TabsTrigger>
                <TabsTrigger value="Complete" data-testid="tab-complete">Completed</TabsTrigger>
              </TabsList>
            </Tabs>
          </div>

          {error ? <LoadError label="projects" error={error} retry={() => void refetch()} /> : isLoading ? (
            <div className={tiled ? tileGrid : "grid gap-2"}>
              {[1, 2, 3, 4, 5, 6].map((i) => (
                <Card key={i} className="space-y-2 p-3">
                  <Skeleton className="h-5 w-3/4" />
                  <Skeleton className="h-4 w-1/2" />
                  {tiled && <Skeleton className="h-12 w-full" />}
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
                <p className="text-sm text-muted-foreground mb-3">
                  {searchQuery 
                    ? "Try adjusting your search" 
                    : statusFilter === "Active" 
                      ? "Get started by creating your first project"
                      : "Mark projects as complete to see them here"}
                </p>
                {!searchQuery && statusFilter === "Active" && (
                  <Button onClick={() => setCreateDialogOpen(true)} className="gap-2" data-testid="button-create-first-project">
                    <Plus className="h-4 w-4" />
                    Create Project
                  </Button>
                )}
              </CardContent>
            </Card>
          ) : (
            <AlphabetIndex names={recent ? [] : filteredProjects.map(clientTitle)}>
              <div data-testid="project-results" data-view={view} className={tiled ? tileGrid : "rounded-xl bg-card divide-y divide-border/60"}>
                {filteredProjects.map((project, i) => (
                  <ProjectCard
                    key={project.id}
                    project={project}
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

      <CreateProjectDialog open={createDialogOpen} onOpenChange={setCreateDialogOpen} />
    </div>
  );
}

function ProjectCard({ project, label, index, href, exportsEnabled, tiled }: { project: ProjectWithStats; label?: string; index: number; href: string; exportsEnabled: boolean; tiled: boolean }) {
  const title = clientTitle(project);
  const business = project.commercialName?.trim();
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
            className={cn(
              "flex h-full min-w-0 overflow-hidden transition-colors hover:bg-muted/50 active:bg-muted/70",
              tiled ? "flex-col" : "flex-col border-0 bg-transparent shadow-none md:flex-row md:items-center",
            )}
            data-testid={`card-project-${project.id}`}
          >
            <CardHeader className={cn(
              "flex-1 min-w-0 space-y-0 px-3 pb-0 sm:px-4",
              tiled ? "flex-col-reverse justify-end gap-2 pt-3 max-[360px]:px-2" : "flex-row items-start gap-2 pt-2.5 pr-11 sm:pr-12 md:items-center md:pb-2.5 md:pr-2",
            )}>
              <div className="min-w-0 flex-1">
                <CardTitle className={cn("text-[15px] font-semibold leading-snug line-clamp-2 break-words", tiled && "min-h-[2.75em]")} title={project.name}>
                  {title}
                </CardTitle>
                {business && compareNames(title, business) !== 0 && (
                  <CardDescription className="truncate text-xs" title={business}>{business}</CardDescription>
                )}
                {label && (
                  <CardDescription className="break-words text-xs">{label}</CardDescription>
                )}
              </div>
              <StatusBadge className={cn("self-start md:self-auto w-fit", tiled && "max-[360px]:px-1.5 max-[360px]:text-[11px]")} tone={statusTones[project.status ?? ""] ?? "neutral"}>
                {project.status}
              </StatusBadge>
            </CardHeader>
            <CardContent className={cn(
              "flex flex-wrap items-center gap-x-2 gap-y-1.5 px-3 pb-2.5 text-xs text-muted-foreground sm:px-4 sm:pb-3",
              tiled ? "pt-3 max-[360px]:px-2 max-[360px]:gap-x-1" : "pt-1 md:w-64 md:py-3 md:pr-12",
            )}>
              <span>Items <span className="font-medium tabular-nums text-foreground">{project.totalItems}</span></span>
              <span className="ml-auto">
                <span className={tiled ? "sr-only sm:not-sr-only" : undefined}>Complete </span>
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
                size="icon"
                variant="ghost"
                aria-label={`Actions for ${title}${label ? `, ${label}` : ""}`}
                className="size-10 text-muted-foreground"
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
            <DropdownMenuItem
              onSelect={() => setDeleteDialogOpen(true)}
              className="mt-1 border-t pt-2 text-destructive focus:text-destructive"
              data-testid={`menu-delete-${project.id}`}
            >
              <Trash2 className="h-4 w-4 mr-2" />
              Delete
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      <AlertDialog open={deleteDialogOpen} onOpenChange={setDeleteDialogOpen}>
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
