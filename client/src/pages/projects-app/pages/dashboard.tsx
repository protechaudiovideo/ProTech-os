import { LoadError } from '@/components/load-error';
import { Link } from "wouter";
import { AlphabetIndex, compareNames } from "@/components/alphabet-index";
import { projectPaths } from "@/pages/projects-app/lib/project-urls";
import { useQuery, useMutation } from "@tanstack/react-query";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { StatusBadge, type StatusTone } from "@/components/ds";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { 
  Plus, 
  Search, 
  FolderKanban, 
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

export default function Dashboard() {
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
  const filteredProjects = useMemo(() => {
    const query = searchQuery.toLowerCase();
    return (projects ?? []).filter((project) =>
      (statusFilter === "Active" ? project.status !== "Complete" : project.status === "Complete") &&
      (project.name.toLowerCase().includes(query) || project.clientName?.toLowerCase().includes(query))
    ).sort((a, b) => compareNames(a.name, b.name));
  }, [projects, searchQuery, statusFilter]);

  return (
    <div className="min-h-full w-full">
      <div className="w-full min-w-0 px-4 pt-3 pb-4 sm:p-6 max-w-7xl mx-auto space-y-3 sm:space-y-6 box-border overflow-x-hidden">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h1 className="font-heading text-xl font-semibold tracking-tight" data-testid="text-page-title">
              Projects
            </h1>
            <p className="text-sm text-muted-foreground">
              Overview of your projects and materials
            </p>
          </div>
          <div className="flex shrink-0 gap-2 justify-end">
            <Button size="icon" onClick={() => setCreateDialogOpen(true)} className="h-8 w-8 min-h-0 sm:h-9 sm:w-auto sm:px-4 sm:gap-2" data-testid="button-new-project">
              <Plus className="h-4 w-4" />
              <span className="hidden sm:inline">New Project</span>
            </Button>
          </div>
        </div>

        <div className="space-y-3">
          <div className="flex items-center gap-2 sm:justify-between">
            <div className="relative flex-1 min-w-0 sm:max-w-sm">
              <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
              <Input
                placeholder="Search projects..."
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
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
              {[1, 2, 3, 4, 5, 6].map((i) => (
                <Card key={i}>
                  <CardHeader>
                    <Skeleton className="h-5 w-3/4" />
                    <Skeleton className="h-4 w-1/2" />
                  </CardHeader>
                  <CardContent className="space-y-3">
                    <Skeleton className="h-4 w-full" />
                    <Skeleton className="h-4 w-2/3" />
                    <div className="flex gap-2">
                      <Skeleton className="h-8 w-20" />
                      <Skeleton className="h-8 w-20" />
                    </div>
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
            <AlphabetIndex names={filteredProjects.map((project) => project.name)}>
              <div className="grid grid-cols-1 min-w-0 rounded-xl bg-card divide-y divide-border/60 md:rounded-none md:bg-transparent md:divide-y-0 md:gap-4 md:grid-cols-2 lg:grid-cols-3">
                {filteredProjects.map((project, i) => (
                  <ProjectCard
                    key={project.id}
                    project={project}
                    index={i}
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

function ProjectCard({ project, index, href, exportsEnabled }: { project: ProjectWithStats; index: number; href: string; exportsEnabled: boolean }) {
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

  const handleMarkComplete = (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    markCompleteMutation.mutate();
  };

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

  const handleMarkActive = (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    markActiveMutation.mutate();
  };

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

  const handleExport = (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (!exportsEnabled) return;
    window.open(`/api/projects/projects/${project.id}/export/excel`, "_blank");
  };

  const handleDuplicate = (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    duplicateMutation.mutate();
  };

  const handleDeleteClick = (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setDeleteDialogOpen(true);
  };

  const handleConfirmDelete = () => {
    deleteMutation.mutate();
    setDeleteDialogOpen(false);
  };

  return (
    <>
      <Link href={href} data-alpha-index={index} className="block min-w-0 max-w-full">
        <Card className="cursor-pointer h-full min-w-0 max-w-full overflow-hidden rounded-none border-0 bg-transparent shadow-none transition-colors hover:bg-muted/50 active:bg-muted/70 md:rounded-xl md:border md:bg-card md:shadow-sm" data-testid={`card-project-${project.id}`}>
          <CardHeader className="px-3 pt-2.5 pb-0 sm:px-4 sm:pt-3 space-y-0">
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0 flex-1">
                <CardTitle className="text-[15px] font-semibold leading-snug line-clamp-2 break-words" title={project.name}>{project.name}</CardTitle>
                {project.clientName && (
                  <CardDescription className="text-xs line-clamp-1">{project.clientName}</CardDescription>
                )}
              </div>
              <div className="flex shrink-0 items-center gap-0.5">
                <StatusBadge tone={statusTones[project.status ?? ""] ?? "neutral"}>
                  {project.status}
                </StatusBadge>
                <DropdownMenu>
                  <DropdownMenuTrigger asChild onClick={(e) => e.preventDefault()}>
                    <Button 
                      size="icon" 
                      variant="ghost" 
                      className="h-7 w-7 min-h-0 text-muted-foreground"
                      data-testid={`button-project-menu-${project.id}`}
                    >
                      <MoreHorizontal className="h-4 w-4" />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" onClick={(e) => e.stopPropagation()}>
                    <DropdownMenuItem
                      onClick={handleExport}
                      disabled={!exportsEnabled}
                      title={exportsEnabled ? "Export project" : "Exports are disabled in Settings"}
                      data-testid={`menu-export-${project.id}`}
                    >
                      <FileDown className="h-4 w-4 mr-2" />
                      {exportsEnabled ? "Export" : "Export · Off in Settings"}
                    </DropdownMenuItem>
                    <DropdownMenuItem 
                      onClick={handleDuplicate} 
                      disabled={duplicateMutation.isPending}
                      data-testid={`menu-duplicate-${project.id}`}
                    >
                      <Copy className="h-4 w-4 mr-2" />
                      {duplicateMutation.isPending ? "Duplicating..." : "Duplicate"}
                    </DropdownMenuItem>
                    {project.status !== "Complete" && (
                      <DropdownMenuItem 
                        onClick={handleMarkComplete} 
                        disabled={markCompleteMutation.isPending}
                        data-testid={`menu-mark-complete-${project.id}`}
                      >
                        <Check className="h-4 w-4 mr-2" />
                        {markCompleteMutation.isPending ? "Updating..." : "Mark Complete"}
                      </DropdownMenuItem>
                    )}
                    {project.status === "Complete" && (
                      <DropdownMenuItem 
                        onClick={handleMarkActive} 
                        disabled={markActiveMutation.isPending}
                        data-testid={`menu-mark-active-${project.id}`}
                      >
                        <RotateCcw className="h-4 w-4 mr-2" />
                        {markActiveMutation.isPending ? "Updating..." : "Mark Active"}
                      </DropdownMenuItem>
                    )}
                    <DropdownMenuItem 
                      onClick={handleDeleteClick} 
                      className="mt-1 border-t pt-2 text-destructive focus:text-destructive"
                      data-testid={`menu-delete-${project.id}`}
                    >
                      <Trash2 className="h-4 w-4 mr-2" />
                      Delete
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              </div>
            </div>
          </CardHeader>
          <CardContent className="px-3 pb-2.5 pt-1 sm:px-4 sm:pb-3">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs text-muted-foreground">
              <span>Items <span className="font-medium tabular-nums text-foreground">{project.totalItems}</span></span>
              <span className="ml-auto contents">
                <span className="ml-auto">Complete <span className="font-medium tabular-nums text-foreground">{project.percentComplete}%</span></span>
                <span className="h-1 w-full overflow-hidden rounded-full bg-muted" aria-hidden>
                  <span className="block h-full rounded-full bg-primary" style={{ width: `${Math.min(100, Math.max(0, project.percentComplete ?? 0))}%` }} />
                </span>
              </span>
            </div>
          </CardContent>
        </Card>
      </Link>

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
