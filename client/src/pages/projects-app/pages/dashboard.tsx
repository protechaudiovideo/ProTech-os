import { Link } from "wouter";
import { projectPaths } from "@/pages/projects-app/lib/project-urls";
import { useQuery, useMutation } from "@tanstack/react-query";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/pages/projects-app/components/ui/card";
import { Button } from "@/pages/projects-app/components/ui/button";
import { Badge } from "@/pages/projects-app/components/ui/badge";
import { Input } from "@/pages/projects-app/components/ui/input";
import { Skeleton } from "@/pages/projects-app/components/ui/skeleton";
import { Tabs, TabsList, TabsTrigger } from "@/pages/projects-app/components/ui/tabs";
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
  Upload
} from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/pages/projects-app/components/ui/dropdown-menu";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/pages/projects-app/components/ui/alert-dialog";
import { useState } from "react";
import type { ProjectWithStats } from "@shared/schema/projects";
import { CreateProjectDialog } from "@/pages/projects-app/components/create-project-dialog";
import { ImportDialog } from "@/pages/projects-app/components/import-dialog";
import { apiRequest, queryClient } from "@/pages/projects-app/lib/queryClient";
import { useToast } from "@/pages/projects-app/hooks/use-toast";
import { useFeatureSettings } from "@/pages/projects-app/hooks/use-feature-settings";

export default function Dashboard() {
  const [searchQuery, setSearchQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<"Active" | "Complete">("Active");
  const [createDialogOpen, setCreateDialogOpen] = useState(false);
  const [importDialogOpen, setImportDialogOpen] = useState(false);

  const { data: projects, isLoading } = useQuery<ProjectWithStats[]>({
    queryKey: ["/api/projects"],
  });
  const { features, isLoading: featureSettingsLoading } = useFeatureSettings();
  const exportsEnabled = Boolean(features?.exports);

  const searchFilteredProjects = projects?.filter((project) => {
    const matchesSearch = project.name.toLowerCase().includes(searchQuery.toLowerCase()) ||
      project.clientName?.toLowerCase().includes(searchQuery.toLowerCase());
    return matchesSearch;
  }) || [];

  const filteredProjects = searchFilteredProjects.filter(p => 
    statusFilter === "Active" ? p.status !== "Complete" : p.status === "Complete"
  );

  return (
    <div className="min-h-full w-full">
      <div className="w-full min-w-0 px-4 py-4 sm:p-6 max-w-7xl mx-auto space-y-4 sm:space-y-6 box-border overflow-x-hidden">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h1 className="font-heading text-2xl font-semibold tracking-tight" data-testid="text-page-title">
              Projects
            </h1>
            <p className="text-sm sm:text-base text-muted-foreground">
              Overview of your projects and materials
            </p>
          </div>
          <div className="flex shrink-0 gap-2 justify-end">
            <Button variant="outline" size="icon" onClick={() => setImportDialogOpen(true)} className="sm:w-auto sm:px-4 sm:gap-2" data-testid="button-import">
              <Upload className="h-4 w-4" />
              <span className="hidden sm:inline">Import</span>
            </Button>
            <Button size="icon" onClick={() => setCreateDialogOpen(true)} className="sm:w-auto sm:px-4 sm:gap-2" data-testid="button-new-project">
              <Plus className="h-4 w-4" />
              <span className="hidden sm:inline">New Project</span>
            </Button>
          </div>
        </div>

        <div className="space-y-4">
          <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
            <div className="relative flex-1 max-w-sm">
              <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
              <Input
                placeholder="Search projects..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="pl-9"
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

          {isLoading ? (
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
              <CardContent className="flex flex-col items-center justify-center py-12 text-center">
                <FolderKanban className="h-12 w-12 text-muted-foreground mb-4" />
                <h3 className="text-lg font-semibold mb-2">
                  {statusFilter === "Active" ? "No active projects" : "No completed projects"}
                </h3>
                <p className="text-muted-foreground mb-4">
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
            <div className="grid grid-cols-1 min-w-0 gap-3 sm:gap-4 md:grid-cols-2 lg:grid-cols-3">
              {filteredProjects.map((project) => (
                <ProjectCard
                  key={project.id}
                  project={project}
                  href={projectPaths(projects || []).get(project.id)!}
                  exportsEnabled={!featureSettingsLoading && exportsEnabled}
                />
              ))}
            </div>
          )}
        </div>
      </div>

      <CreateProjectDialog open={createDialogOpen} onOpenChange={setCreateDialogOpen} />
      <ImportDialog open={importDialogOpen} onOpenChange={setImportDialogOpen} />
    </div>
  );
}

function ProjectCard({ project, href, exportsEnabled }: { project: ProjectWithStats; href: string; exportsEnabled: boolean }) {
  const { toast } = useToast();
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);
  
  const statusColors = {
    Active: "bg-green-500/10 text-green-700 dark:text-green-400",
    Complete: "bg-blue-500/10 text-blue-700 dark:text-blue-400",
    "On Hold": "bg-yellow-500/10 text-yellow-700 dark:text-yellow-400",
    Archived: "bg-gray-500/10 text-gray-700 dark:text-gray-400",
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
      <Link href={href} className="block min-w-0 max-w-full">
        <Card className="hover-elevate cursor-pointer h-full min-w-0 max-w-full overflow-hidden" data-testid={`card-project-${project.id}`}>
          <CardHeader className="p-4 pb-2 sm:p-6 sm:pb-3">
            <div className="flex items-start justify-between gap-2">
              <div className="space-y-1 min-w-0 flex-1 overflow-hidden">
                <CardTitle className="text-base sm:text-lg truncate" title={project.name}>{project.name}</CardTitle>
                {project.clientName && (
                  <CardDescription className="truncate">{project.clientName}</CardDescription>
                )}
              </div>
              <div className="flex shrink-0 items-center gap-1 sm:gap-2">
                <Badge 
                  variant="secondary" 
                  className={`text-xs px-2 ${statusColors[project.status as keyof typeof statusColors] || statusColors.Active}`}
                >
                  {project.status}
                </Badge>
                <DropdownMenu>
                  <DropdownMenuTrigger asChild onClick={(e) => e.preventDefault()}>
                    <Button 
                      size="icon" 
                      variant="ghost" 
                      className="h-8 w-8"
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
                      Export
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
                      className="text-destructive focus:text-destructive"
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
          <CardContent className="px-4 pb-4 pt-2 sm:px-6 sm:pb-6 sm:pt-0">
            <div className="grid grid-cols-2 gap-2 text-sm">
              <div className="min-w-0">
                <span className="text-muted-foreground">Items</span>
                <p className="font-medium tabular-nums">{project.totalItems}</p>
              </div>
              <div className="min-w-0 text-right">
                <span className="text-muted-foreground">Complete</span>
                <p className="font-medium tabular-nums">{project.percentComplete}%</p>
              </div>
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
