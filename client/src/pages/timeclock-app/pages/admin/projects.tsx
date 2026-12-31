import { PageTools } from '@/shell/PageTools';
import { PageHeader } from '@/components/page-chrome';
import { AlphabetIndex, compareNames } from '@/components/alphabet-index';
import { JobLink } from "@/components/job-link";
import { useState } from "react";
import { useLocation, useSearch } from "wouter";
import { useQuery, useMutation } from "@tanstack/react-query";
import { useForm } from "react-hook-form";
import type { Resolver } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { queryClient, apiRequest, timeclockFetch } from "@/pages/timeclock-app/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { AddressAutocomplete } from "@/pages/timeclock-app/components/address-autocomplete";
import { canSelect, type TimeclockJob } from "@/pages/timeclock-app/components/project-selector";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form";
import { Skeleton } from "@/components/ui/skeleton";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger } from "@/components/ui/alert-dialog";
import { Plus, Archive, Download, Search, FolderKanban, Clock as ClockIcon, Trash2 } from "lucide-react";
import { EditIcon } from "@/components/ds/edit-icon";
import { insertProjectSchema, type Project, type InsertProject, type TimeEntryWithProject } from "@shared/schema/timeclock";
import { z } from "zod";
import { Segmented } from "@/components/ds/segmented";
import { cn } from "@/pages/timeclock-app/lib/utils";

const outsidePicker = (project: TimeclockJob) => project.status === "active" && !canSelect(project);

function PickerIssue({ project }: { project: TimeclockJob }) {
  if (!outsidePicker(project)) return null;
  return (
    <p className="mt-1 text-xs font-normal leading-4 text-warn [overflow-wrap:anywhere]">
      <span className="font-medium">Not in picker</span>{project.selectionIssue && ` · ${project.selectionIssue}`}
    </p>
  );
}

export default function AdminProjects() {
  const { toast } = useToast();
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<"all" | "active" | "archived" | "review">("all");
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editingProject, setEditingProject] = useState<Project | null>(null);
  const [hoursProject, setHoursProject] = useState<Project | null>(null);
  const [deletingProject, setDeletingProject] = useState<Project | null>(null);
  const [deleteError, setDeleteError] = useState("");

  const { data: projects = [], isLoading, isError, refetch } = useQuery<TimeclockJob[]>({
    queryKey: ["/api/projects"],
  });

  const [path, navigate] = useLocation();
  const params = new URLSearchParams(useSearch());
  const requestedId = params.get("projectId");
  const requestedProject = requestedId ? projects.find(row => row.id === requestedId) : undefined;

  const form = useForm<InsertProject>({
    resolver: zodResolver(insertProjectSchema.omit({ name: true }).extend({
      clientName: z.string().min(1, "Client name is required"),
    })) as unknown as Resolver<InsertProject>, // zod 4 input/output types
    defaultValues: {
      name: "",
      clientName: "",
      address: "",
      status: "active",
    },
  });

  const sync = useMutation({
    mutationFn: () => apiRequest("POST", "/api/projects/sync", {}),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/projects"] });
      toast({ title: "Accepted jobs synced" });
    },
    onError: (error: Error) => toast({ title: "Sync failed", description: error.message, variant: "destructive" }),
  });

  const createMutation = useMutation({
    mutationFn: (data: InsertProject) => apiRequest("POST", "/api/projects", data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/projects"] });
      toast({ title: "Saved for review. Link an accepted job to enable clock-in." });
      setDialogOpen(false);
      form.reset();
    },
    onError: (error: Error) => {
      toast({ title: "Failed to create project", description: error.message, variant: "destructive" });
    },
  });

  const updateMutation = useMutation({
    mutationFn: ({ id, data }: { id: string; data: Partial<InsertProject> }) => 
      apiRequest("PATCH", `/api/projects/${id}`, data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/projects"] });
      toast({ title: "Project updated successfully!" });
      setDialogOpen(false);
      setEditingProject(null);
      form.reset();
    },
    onError: (error: Error) => {
      toast({ title: "Failed to update project", description: error.message, variant: "destructive" });
    },
  });

  const archiveMutation = useMutation({
    mutationFn: (id: string) => apiRequest("PATCH", `/api/projects/${id}`, { status: "archived" }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/projects"] });
      toast({ title: "Project archived successfully!" });
    },
    onError: (error: Error) => {
      toast({ title: "Failed to archive project", description: error.message, variant: "destructive" });
    },
  });

  const deleteMutation = useMutation({
    mutationFn: (id: string) => apiRequest("DELETE", `/api/projects/${id}`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/projects"] });
      toast({ title: "Project deleted successfully!" });
      setDeletingProject(null);
      setDeleteError("");
    },
    onError: (error: Error) => {
      setDeleteError(error.message);
    },
  });

  const openDeleteDialog = (project: Project) => {
    setDeleteError("");
    setDeletingProject(project);
  };

  const handleOpenDialog = (project?: Project) => {
    if (project) {
      setEditingProject(project);
      form.reset({
        name: project.name,
        clientName: project.clientName || "",
        address: project.address || "",
        status: project.status,
      });
    } else {
      setEditingProject(null);
      form.reset({
        name: "",
        clientName: "",
        address: "",
        status: "active",
      });
    }
    setDialogOpen(true);
  };

  const handleSubmit = (data: InsertProject) => {
    // Auto-fill name from clientName if not editing
    const submitData = {
      ...data,
      name: data.clientName || "Project",
      status: editingProject ? data.status : "active",
    };
    if (editingProject) {
      updateMutation.mutate({ id: editingProject.id, data: submitData });
    } else {
      createMutation.mutate(submitData);
    }
  };

  const filteredProjects = projects
    .filter(p => statusFilter === "review" ? outsidePicker(p) : statusFilter === "all" || p.status === statusFilter)
    .filter(p => 
      p.name.toLowerCase().includes(search.toLowerCase()) ||
      p.clientName?.toLowerCase().includes(search.toLowerCase()) ||
      p.address?.toLowerCase().includes(search.toLowerCase())
    )
    .sort((a, b) => compareNames(a.clientName || a.name, b.clientName || b.name));

  const activeCount = projects.filter(p => p.status === "active").length;
  const reviewCount = projects.filter(outsidePicker).length;
  const archivedCount = projects.filter(p => p.status === "archived").length;

  return (
    <div className="min-w-0 px-4 pt-3 md:p-6 space-y-3 md:space-y-4" data-testid="projects-page">
      <div className="flex items-center justify-between gap-4 flex-wrap">
        <div>
          <PageHeader title="Projects" />
          <p className="text-muted-foreground text-sm mt-1">
            Accepted jobs appear automatically. Open Hours to check a job link.
          </p>
        </div>
        <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
          <PageTools search={
            <div className="relative min-w-0 flex-1 basis-full sm:basis-auto sm:max-w-sm">
              <Search className="pointer-events-none absolute z-10 left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
              <Input
                aria-label="Search projects" placeholder="Search projects"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                leadingIconInset
                data-testid="input-search-projects"
              />
            </div>
          } action={
            <DialogTrigger asChild>
              <Button size="sm" className="gap-1.5" onClick={() => handleOpenDialog()} data-testid="button-add-project">
                <Plus />
                <span>Add <span>Project</span></span>
              </Button>
            </DialogTrigger>
          } />
          <DialogContent>
            <DialogHeader>
              <DialogTitle>{editingProject ? "Edit Project" : "Add New Project"}</DialogTitle>
              {!editingProject && <p className="text-sm text-muted-foreground">Check for an existing job first. Use the name and site address saved in Clients.</p>}
            </DialogHeader>
            <Form {...form}>
              <form onSubmit={form.handleSubmit(handleSubmit)} className="space-y-4">
                <FormField
                  control={form.control}
                  name="clientName"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>Client Name <span className="text-destructive">*</span></FormLabel>
                      <FormControl>
                        <Input 
                          placeholder="e.g., Acme Corporation" 
                          {...field} 
                          value={field.value || ""} 
                          data-testid="input-client-name" 
                        />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />
                <FormField
                  control={form.control}
                  name="address"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>Address</FormLabel>
                      <FormControl>
                        <AddressAutocomplete
                          value={field.value || ""}
                          onChange={field.onChange}
                          placeholder="Start typing an address..."
                          data-testid="input-project-address"
                        />
                      </FormControl>
                    </FormItem>
                  )}
                />
                <div className="flex gap-3 pt-2">
                  <Button 
                    type="button" 
                    variant="outline" 
                    className="flex-1"
                    onClick={() => setDialogOpen(false)}
                  >
                    Cancel
                  </Button>
                  <Button 
                    type="submit" 
                    className="flex-1"
                    disabled={createMutation.isPending || updateMutation.isPending}
                    data-testid="button-save-project"
                  >
                    {(createMutation.isPending || updateMutation.isPending) ? "Saving..." : "Save"}
                  </Button>
                </div>
              </form>
            </Form>
          </DialogContent>
        </Dialog>
      </div>

      {requestedId && !requestedProject && !isLoading && !isError && (
        <p role="alert" className="text-sm">This Timeclock project is unavailable. Check its link on the job.</p>
      )}
      {!isLoading && !isError && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground" data-testid="project-picker-summary">
          <span>{activeCount - reviewCount} in picker</span>
          <Button
            type="button"
            variant="link"
            size="inline"
            aria-pressed={statusFilter === "review"}
            className="-mx-1.5 px-2 aria-pressed:bg-accent"
            onClick={() => setStatusFilter(statusFilter === "review" ? "all" : "review")}
            data-testid="button-filter-review"
          >
            {reviewCount} not in picker
          </Button>
          <Button variant="ghost" size="sm" disabled={sync.isPending} onClick={() => sync.mutate()}>
            {sync.isPending ? "Syncing…" : "Sync accepted jobs"}
          </Button>
          <a href="/api/timeclock/projects/review.csv" download className="inline-flex min-h-9 items-center gap-1 font-medium text-primary sm:ml-auto">
            <Download aria-hidden className="size-3.5" /> Download review CSV
          </a>
        </div>
      )}
      <div className="flex items-center gap-2 flex-wrap">
        <Segmented
          aria-label="Project status"
          value={statusFilter}
          onChange={setStatusFilter}
          className="w-full sm:w-auto"
          size="compact"
          options={[
            { value: "all", label: "All", testId: "button-filter-all" },
            { value: "active", label: `Active (${activeCount})`, testId: "button-filter-active" },
            { value: "archived", label: `Archived (${archivedCount})`, testId: "button-filter-archived" },
          ]}
        />
      </div>

      {isLoading ? (
        <Skeleton className="h-48" />
      ) : isError ? (
        <p role="alert" className="text-sm">Couldn’t load projects. <Button size="sm" variant="outline" onClick={() => refetch()}>Retry</Button></p>
      ) : filteredProjects.length === 0 ? (
        <Card>
          <CardContent className="flex flex-col items-center justify-center py-8">
            <FolderKanban className="h-6 w-6 text-muted-foreground/50 mb-2" />
            <h3 className="text-base font-medium mb-1">No projects found</h3>
            <p className="text-muted-foreground text-sm text-center">
              {search ? "Try adjusting your search" : statusFilter === "review" ? "All active projects are in the picker." : "Check the project status filter."}
            </p>
          </CardContent>
        </Card>
      ) : (
        <AlphabetIndex names={filteredProjects.map(p => p.clientName || p.name)}>
          <div className="overflow-hidden rounded-xl border border-line bg-surface md:hidden">
            {filteredProjects.map((project, i) => (
              <div key={project.id} data-alpha-index={i} className="min-w-0 border-b border-line last:border-b-0" data-testid={`card-project-${project.id}`}>
                <div className="min-w-0 px-3 py-2.5">
                  <div className="flex min-w-0 items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="break-words text-[15px] font-medium leading-5 [overflow-wrap:anywhere]">
                        {project.clientName || project.name}
                      </div>
                      <div className="mt-0.5 break-words text-[12px] leading-4 text-muted-foreground [overflow-wrap:anywhere]">
                        {project.address || "No address"}
                      </div>
                      <PickerIssue project={project} />
                    </div>
                    <Badge
                      variant="secondary"
                      className={cn(
                        "shrink-0 text-xs",
                        project.status === "active"
                          ? "bg-chart-3/15 text-chart-3"
                          : "bg-muted text-muted-foreground",
                      )}
                    >
                      {project.status}
                    </Badge>
                  </div>
                  <div className="mt-2 flex flex-wrap gap-2 [&_button]:min-h-10">
                    <Button
                      variant="outline"
                      size="sm"
                      className="gap-1.5 px-2.5"
                      onClick={() => setHoursProject(project)}
                      data-testid={`button-hours-mobile-${project.id}`}
                    >
                      <ClockIcon className="h-3.5 w-3.5" />
                      Hours
                    </Button>
                    <details className="min-w-0 open:basis-full">
                      <summary className="cursor-pointer rounded-lg bg-muted px-3 py-2 text-sm" data-testid={'project-actions-' + project.id}>Actions</summary>
                      <div className="mt-2 flex flex-wrap gap-2 border-t pt-2">
                    <Button
                      variant="outline"
                      size="sm"
                      className="gap-1.5 px-2.5"
                      disabled={!!project.coreProjectId} title={project.coreProjectId ? "Edit the client or linked job" : undefined} onClick={() => handleOpenDialog(project)}
                      data-testid={`button-edit-mobile-${project.id}`}
                    >
                      <EditIcon />
                      Edit
                    </Button>
                    {project.status === "active" && (
                      <AlertDialog>
                        <AlertDialogTrigger asChild>
                          <Button
                            variant="outline"
                            size="sm"
                            className="gap-1.5 px-2.5"
                            data-testid={`button-archive-mobile-${project.id}`}
                          >
                            <Archive className="h-3.5 w-3.5" />
                            Archive
                          </Button>
                        </AlertDialogTrigger>
                        <AlertDialogContent>
                          <AlertDialogHeader>
                            <AlertDialogTitle>Archive Project</AlertDialogTitle>
                            <AlertDialogDescription className="break-words [overflow-wrap:anywhere]">
                              Are you sure you want to archive "{project.clientName || project.name}"?
                              Archived projects won't appear in clock-in selections but existing time
                              entries will be preserved.
                            </AlertDialogDescription>
                          </AlertDialogHeader>
                          <AlertDialogFooter>
                            <AlertDialogCancel>Cancel</AlertDialogCancel>
                            <AlertDialogAction onClick={() => archiveMutation.mutate(project.id)}>
                              Archive
                            </AlertDialogAction>
                          </AlertDialogFooter>
                        </AlertDialogContent>
                      </AlertDialog>
                    )}
                    <Button
                      variant="ghost"
                      size="sm"
                      tone="destructive" className="ml-auto gap-1.5 px-2.5"
                      onClick={() => openDeleteDialog(project)}
                      data-testid={`button-delete-mobile-${project.id}`}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      Delete project
                    </Button>
                      </div>
                    </details>
                  </div>
                </div>
              </div>
            ))}
          </div>

          <Card className="hidden min-w-0 overflow-hidden md:block">
          <Table className="table-fixed text-sm">
            <TableHeader>
              <TableRow className="bg-muted/50">
                <TableHead className="font-semibold py-2">Client</TableHead>
                <TableHead className="font-semibold py-2">Address</TableHead>
                <TableHead className="font-semibold py-2 w-20">Status</TableHead>
                <TableHead className="font-semibold py-2 w-52 text-right">Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {filteredProjects.map((project, i) => (
                <TableRow key={project.id} data-alpha-index={i} className="group" data-testid={`row-project-${project.id}`}>
                  <TableCell className="py-2 font-medium">
                    <div className="break-words [overflow-wrap:anywhere]">{project.clientName || project.name}</div>
                    <PickerIssue project={project} />
                  </TableCell>
                  <TableCell className="py-2 text-muted-foreground">
                    <div className="break-words [overflow-wrap:anywhere]">{project.address || "—"}</div>
                  </TableCell>
                  <TableCell className="py-2">
                    <Badge 
                      variant="secondary"
                      className={cn(
                        "text-xs",
                        project.status === "active" 
                          ? "bg-chart-3/15 text-chart-3" 
                          : "bg-muted text-muted-foreground"
                      )}
                    >
                      {project.status}
                    </Badge>
                  </TableCell>
                  <TableCell className="py-2">
                    <div className="flex items-center justify-end gap-0.5">
                      <Button
                        variant="ghost"
                        size="icon"
                        className="size-7 shrink-0"
                        onClick={() => setHoursProject(project)}
                        aria-label={`View logged hours for ${project.clientName || project.name}`}
                        data-testid={`button-hours-${project.id}`}
                        title="View logged hours"
                      >
                        <ClockIcon className="h-3.5 w-3.5" />
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon"
                        className="size-7 shrink-0"
                        disabled={!!project.coreProjectId} title={project.coreProjectId ? "Edit the client or linked job" : undefined} onClick={() => handleOpenDialog(project)}
                        aria-label={`Edit ${project.name}`}
                        data-testid={`button-edit-${project.id}`}
                      >
                        <EditIcon />
                      </Button>
                      {project.status === "active" && (
                        <AlertDialog>
                          <AlertDialogTrigger asChild>
                            <Button 
                              variant="ghost" 
                              size="icon"
                              className="size-7 shrink-0"
                              aria-label={`Archive project for ${project.clientName || project.name}`}
                              data-testid={`button-archive-${project.id}`}
                            >
                              <Archive className="h-3.5 w-3.5" />
                            </Button>
                          </AlertDialogTrigger>
                          <AlertDialogContent>
                            <AlertDialogHeader>
                              <AlertDialogTitle>Archive Project</AlertDialogTitle>
                              <AlertDialogDescription>
                                Are you sure you want to archive "{project.clientName || project.name}"? 
                                Archived projects won't appear in clock-in selections but 
                                existing time entries will be preserved.
                              </AlertDialogDescription>
                            </AlertDialogHeader>
                            <AlertDialogFooter>
                              <AlertDialogCancel>Cancel</AlertDialogCancel>
                              <AlertDialogAction
                                onClick={() => archiveMutation.mutate(project.id)}
                              >
                                Archive
                              </AlertDialogAction>
                            </AlertDialogFooter>
                          </AlertDialogContent>
                        </AlertDialog>
                      )}
                      <Button
                        variant="ghost"
                        size="sm"
                        inset="compact" tone="destructive" className="gap-1 hover:text-destructive"
                        onClick={() => openDeleteDialog(project)}
                        data-testid={`button-delete-${project.id}`}
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                        Delete<span className="sr-only"> project</span>
                      </Button>
                    </div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          </Card>
        </AlphabetIndex>
      )}

      <AlertDialog
        open={!!deletingProject}
        onOpenChange={(open) => {
          if (!open && !deleteMutation.isPending) {
            setDeletingProject(null);
            setDeleteError("");
          }
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete project permanently?</AlertDialogTitle>
            <AlertDialogDescription className="break-words [overflow-wrap:anywhere]">
              This permanently deletes the Timeclock record "{deletingProject?.clientName || deletingProject?.name}" and
              cannot be undone. Projects linked to time entries or requests cannot be deleted.
              Archive the project instead to preserve its history.
            </AlertDialogDescription>
          </AlertDialogHeader>
          {deleteError && (
            <div
              role="alert"
              className="break-words rounded-md border border-destructive/50 bg-destructive/10 p-3 text-sm text-destructive [overflow-wrap:anywhere]"
              data-testid="delete-project-error"
            >
              {deleteError}
            </div>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={deleteMutation.isPending}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              disabled={deleteMutation.isPending}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              onClick={(event) => {
                event.preventDefault();
                if (deletingProject) deleteMutation.mutate(deletingProject.id);
              }}
              data-testid="button-confirm-delete-project"
            >
              {deleteMutation.isPending ? "Deleting..." : "Delete project"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <ProjectHoursDialog
        project={hoursProject ?? requestedProject ?? null}
        onClose={() => {
          setHoursProject(null);
          if (requestedId) {
            params.delete("projectId");
            navigate(path + (params.size ? "?" + params : ""), { replace: true });
          }
          // A manager can change the linked job in this dialog.
          void queryClient.invalidateQueries({ queryKey: ["/api/projects"], exact: true });
        }}
      />
    </div>
  );
}

function ProjectHoursDialog({ project, onClose }: { project: Project | null; onClose: () => void }) {
  const { data, isLoading } = useQuery<{ project: Project; entries: TimeEntryWithProject[] }>({
    queryKey: ["/api/projects", project?.id, "time-entries"],
    enabled: !!project,
    queryFn: async () => {
      const res = await timeclockFetch(`/api/projects/${project!.id}/time-entries`, {
        credentials: "include",
      });
      if (!res.ok) throw new Error(await res.text());
      return res.json();
    },
  });

  const entries = data?.entries ?? [];

  const computeMinutes = (e: TimeEntryWithProject) => {
    if (!e.clockOutTime) return 0;
    const ms = new Date(e.clockOutTime).getTime() - new Date(e.clockInTime).getTime();
    const mins = Math.max(0, Math.round(ms / 60000) - (e.breakMinutes || 0));
    return mins;
  };

  const fmtHours = (mins: number) => {
    const h = Math.floor(mins / 60);
    const m = mins % 60;
    return `${h}h ${m.toString().padStart(2, "0")}m`;
  };

  const byUser = new Map<string, { name: string; minutes: number; count: number }>();
  let totalMinutes = 0;
  let activeCount = 0;
  for (const e of entries) {
    const userId = e.userId;
    const name = e.user
      ? e.user.displayName || `${e.user.firstName} ${e.user.lastName}`
      : "Unknown";
    const mins = computeMinutes(e);
    totalMinutes += mins;
    if (!e.clockOutTime) activeCount++;
    const existing = byUser.get(userId) ?? { name, minutes: 0, count: 0 };
    existing.minutes += mins;
    existing.count += 1;
    byUser.set(userId, existing);
  }
  const userRows = Array.from(byUser.values()).sort((a, b) => b.minutes - a.minutes);

  const sortedEntries = [...entries].sort(
    (a, b) => new Date(b.clockInTime).getTime() - new Date(a.clockInTime).getTime(),
  );

  return (
    <Dialog open={!!project} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[85dvh] max-w-2xl overflow-x-hidden overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="break-words [overflow-wrap:anywhere]" data-testid="text-hours-project-name">
            Hours for {project?.clientName || project?.name}
          </DialogTitle>
          {/* SPN-005: the job this Timeclock project tracks time for. */}
          {project && <JobLink module="timeclock" recordId={project.id} />}
        </DialogHeader>
        {isLoading ? (
          <div className="space-y-3">
            <Skeleton className="h-20" />
            <Skeleton className="h-32" />
          </div>
        ) : entries.length === 0 ? (
          <div className="text-center py-8 text-muted-foreground">
            <FolderKanban className="h-10 w-10 mx-auto mb-3 opacity-40" />
            <p className="text-sm">No time entries logged for this project yet.</p>
          </div>
        ) : (
          <div className="space-y-5">
            <div className="grid grid-cols-1 gap-3 min-[390px]:grid-cols-3">
              <Card>
                <CardContent className="p-3">
                  <div className="text-xs text-muted-foreground">Total Hours</div>
                  <div className="text-xl font-semibold" data-testid="text-total-hours">
                    {fmtHours(totalMinutes)}
                  </div>
                </CardContent>
              </Card>
              <Card>
                <CardContent className="p-3">
                  <div className="text-xs text-muted-foreground">Technicians</div>
                  <div className="text-xl font-semibold" data-testid="text-tech-count">
                    {byUser.size}
                  </div>
                </CardContent>
              </Card>
              <Card>
                <CardContent className="p-3">
                  <div className="text-xs text-muted-foreground">Entries</div>
                  <div className="text-xl font-semibold" data-testid="text-entry-count">
                    {entries.length}
                    {activeCount > 0 && (
                      <span className="text-xs text-muted-foreground font-normal ml-1">
                        ({activeCount} active)
                      </span>
                    )}
                  </div>
                </CardContent>
              </Card>
            </div>

            <div>
              <h3 className="font-medium text-sm mb-2">By Technician</h3>
              <Card className="overflow-hidden">
                <div className="divide-y sm:hidden">
                  {userRows.map((row) => (
                    <div className="min-w-0 p-3" key={row.name} data-testid={`card-tech-${row.name}`}>
                      <div className="break-words text-[15px] font-medium leading-5 [overflow-wrap:anywhere]">{row.name}</div>
                      <div className="mt-1 flex justify-between gap-3 text-sm">
                        <span className="text-muted-foreground">{row.count} entries</span>
                        <span className="font-mono">{fmtHours(row.minutes)}</span>
                      </div>
                    </div>
                  ))}
                </div>
                <div className="hidden sm:block">
                <Table className="text-sm">
                  <TableHeader>
                    <TableRow className="bg-muted/50">
                      <TableHead className="py-2">Technician</TableHead>
                      <TableHead className="py-2 w-20 text-right">Entries</TableHead>
                      <TableHead className="py-2 w-28 text-right">Hours</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {userRows.map((row) => (
                      <TableRow key={row.name} data-testid={`row-tech-${row.name}`}>
                        <TableCell className="py-2 font-medium">{row.name}</TableCell>
                        <TableCell className="py-2 text-right text-muted-foreground">
                          {row.count}
                        </TableCell>
                        <TableCell className="py-2 text-right font-mono">
                          {fmtHours(row.minutes)}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
                </div>
              </Card>
            </div>

            <div>
              <h3 className="font-medium text-sm mb-2">All Entries</h3>
              <Card className="overflow-hidden">
                <div className="divide-y sm:hidden">
                  {sortedEntries.map((e) => {
                    const name = e.user
                      ? e.user.displayName || `${e.user.firstName} ${e.user.lastName}`
                      : "Unknown";
                    const dateStr = new Date(e.clockInTime).toLocaleDateString("en-US", {
                      timeZone: "America/New_York",
                      month: "short",
                      day: "numeric",
                      year: "numeric",
                    });
                    return (
                      <div className="min-w-0 p-3" key={e.id} data-testid={`card-entry-${e.id}`}>
                        <div className="flex items-start justify-between gap-3">
                          <div className="min-w-0">
                            <div className="break-words text-[15px] font-medium leading-5 [overflow-wrap:anywhere]">{name}</div>
                            <div className="text-xs text-muted-foreground">
                              {dateStr} · {e.locationType.replace("-", " ")}
                            </div>
                          </div>
                          <div className="shrink-0 font-mono text-sm">
                            {e.clockOutTime ? fmtHours(computeMinutes(e)) : (
                              <Badge variant="secondary">active</Badge>
                            )}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
                <div className="hidden sm:block">
                <Table className="text-sm">
                  <TableHeader>
                    <TableRow className="bg-muted/50">
                      <TableHead className="py-2">Date</TableHead>
                      <TableHead className="py-2">Technician</TableHead>
                      <TableHead className="py-2 hidden sm:table-cell">Type</TableHead>
                      <TableHead className="py-2 w-24 text-right">Hours</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {sortedEntries.map((e) => {
                      const name = e.user
                        ? e.user.displayName || `${e.user.firstName} ${e.user.lastName}`
                        : "Unknown";
                      const dateStr = new Date(e.clockInTime).toLocaleDateString("en-US", {
                        timeZone: "America/New_York",
                        month: "short",
                        day: "numeric",
                        year: "numeric",
                      });
                      return (
                        <TableRow key={e.id} data-testid={`row-entry-${e.id}`}>
                          <TableCell className="py-2 whitespace-nowrap">{dateStr}</TableCell>
                          <TableCell className="py-2">{name}</TableCell>
                          <TableCell className="py-2 text-muted-foreground hidden sm:table-cell capitalize">
                            {e.locationType.replace("-", " ")}
                          </TableCell>
                          <TableCell className="py-2 text-right font-mono">
                            {e.clockOutTime ? (
                              fmtHours(computeMinutes(e))
                            ) : (
                              <Badge variant="secondary">active</Badge>
                            )}
                          </TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
                </div>
              </Card>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
