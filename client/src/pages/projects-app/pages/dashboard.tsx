// Jobs list (D-45 redesign, docs/design-system/): PageHeader "Jobs" whose headline numbers are filters, Active /
// Completed, search, and one ListRow per job (name; customer · stage · date; one readiness badge). The row's "…"
// menu keeps the card menu's actions (export, duplicate, mark complete or active, delete). "New job" is the
// floating + button on phones and the header's primary button on desktop.
import { useMemo, useState, type MouseEvent } from "react";
import { useQuery, useMutation } from "@tanstack/react-query";
import { Briefcase, Check, Copy, FileDown, MoreHorizontal, Plus, RotateCcw, Search, Trash2 } from "lucide-react";
import type { ProjectWithStats } from "@shared/schema/projects";
import { projectStageOrder, PROJECT_STAGES } from "@shared/project-stages";
import { EmptyState, IconButton, ListGroup, ListRow, PageHeader, Segmented, StatusBadge, useFab, useIsPhone, type StatusTone } from "@/components/ds";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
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
import { get } from "@/lib/api";
import { projectPaths } from "@/pages/projects-app/lib/project-urls";
import { CreateProjectDialog } from "@/pages/projects-app/components/create-project-dialog";
import { apiRequest, queryClient } from "@/pages/projects-app/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import { useFeatureSettings } from "@/pages/projects-app/hooks/use-feature-settings";

type Segment = "Active" | "Complete";
type StatFilter = "progress" | "waiting" | "month";

/** The job's readiness, one badge: completed, a parts warning, or ready. */
export function jobReadiness(p: Pick<ProjectWithStats, "status" | "totalItems" | "unaccountedItems" | "installedItems">): { tone: StatusTone; label: string } {
  if (p.status === "Complete") return { tone: "ok", label: "Completed" };
  if (p.status === "On Hold") return { tone: "neutral", label: "On hold" };
  if (p.status === "Archived") return { tone: "neutral", label: "Archived" };
  if (!p.totalItems) return { tone: "neutral", label: "No items" };
  if (p.unaccountedItems > 0) return { tone: "warn", label: `${p.unaccountedItems} waiting` };
  if (p.installedItems >= p.totalItems) return { tone: "ok", label: "Installed" };
  return { tone: "ok", label: "Ready" };
}

const isWaiting = (p: ProjectWithStats) => p.status !== "Complete" && p.unaccountedItems > 0;
const completedThisMonth = (p: ProjectWithStats, now = new Date()) => {
  if (p.status !== "Complete" || !p.updatedAt) return false;
  const d = new Date(p.updatedAt);
  return d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth();
};
const shortDate = (d: string | null | undefined) =>
  d ? new Date(d.length === 10 ? `${d}T12:00:00` : d).toLocaleDateString("en-US", { month: "short", day: "numeric" }) : null;

/** The D-Tools stage of each linked job (CRM projects), when the person can see CRM. Missing stages just don't show. */
function useJobStages() {
  return useQuery<Record<string, string | null>>({
    queryKey: ["os", "crm-project-stages"],
    queryFn: async () => {
      const map: Record<string, string | null> = {};
      for (let page = 1; page <= 4; page++) {
        const r = await get<{ items: Array<{ id: string; stage: string | null }>; pageSize: number }>(`/api/crm/projects?status=all&page=${page}`);
        for (const j of r.items) map[j.id] = j.stage;
        if (r.items.length < r.pageSize) break;
      }
      return map;
    },
    staleTime: 60_000,
    retry: false,
  });
}

export default function Dashboard() {
  const isPhone = useIsPhone();
  const [searchQuery, setSearchQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<Segment>("Active");
  const [statFilter, setStatFilter] = useState<StatFilter | null>(null);
  const [createDialogOpen, setCreateDialogOpen] = useState(false);
  const [deleting, setDeleting] = useState<ProjectWithStats | null>(null);
  const { toast } = useToast();

  const { data: projects, isLoading } = useQuery<ProjectWithStats[]>({ queryKey: ["/api/projects"] });
  const { data: stages } = useJobStages();
  const { features, isLoading: featureSettingsLoading } = useFeatureSettings();
  const exportsEnabled = !featureSettingsLoading && Boolean(features?.exports);

  const newJob = { label: "New job", icon: Plus, onClick: () => setCreateDialogOpen(true), testId: "button-new-project" };
  useFab(isPhone ? newJob : null);

  const all = projects ?? [];
  const paths = useMemo(() => projectPaths(projects || []), [projects]);
  const q = searchQuery.toLowerCase();
  const searched = all.filter((p) => p.name.toLowerCase().includes(q) || p.clientName?.toLowerCase().includes(q));
  const filtered = searched
    .filter((p) => (statusFilter === "Active" ? p.status !== "Complete" : p.status === "Complete"))
    .filter((p) => statFilter === "progress" ? p.status === "Active" : statFilter === "waiting" ? isWaiting(p) : statFilter === "month" ? completedThisMonth(p) : true);

  const toggleStat = (f: StatFilter) => {
    if (statFilter === f) return setStatFilter(null);
    setStatFilter(f);
    setStatusFilter(f === "month" ? "Complete" : "Active");
  };
  const changeSegment = (s: Segment) => {
    setStatusFilter(s);
    if (statFilter && (statFilter === "month") !== (s === "Complete")) setStatFilter(null);
  };

  const deleteMutation = useMutation({
    mutationFn: async (p: ProjectWithStats) => { await apiRequest("DELETE", `/api/projects/${p.id}`); return p; },
    onSuccess: (p) => {
      queryClient.invalidateQueries({ queryKey: ["/api/projects"] });
      toast({ title: "Project deleted", description: `"${p.name}" has been deleted` });
    },
    onError: () => toast({ title: "Failed to delete", description: "There was an error deleting the project", variant: "destructive" }),
  });

  const stageOf = (p: ProjectWithStats) => {
    const s = p.coreProjectId ? stages?.[p.coreProjectId] : null;
    return s && projectStageOrder(s) < PROJECT_STAGES.length ? PROJECT_STAGES[projectStageOrder(s)] : s || null;
  };

  return (
    <div className="min-h-full w-full">
      <div className="mx-auto box-border w-full min-w-0 max-w-5xl px-4 py-4 sm:p-6">
        <PageHeader
          title="Jobs"
          description="Materials, staging and progress for every job"
          primaryAction={isPhone ? undefined : newJob}
          stats={projects ? [
            { value: all.filter((p) => p.status === "Active").length, label: "In progress", onClick: () => toggleStat("progress"), active: statFilter === "progress", testId: "stat-in-progress" },
            { value: all.filter(isWaiting).length, label: "Waiting on parts", tone: all.some(isWaiting) ? "warn" : undefined, onClick: () => toggleStat("waiting"), active: statFilter === "waiting", testId: "stat-waiting-on-parts" },
            { value: all.filter((p) => completedThisMonth(p)).length, label: "Done this month", onClick: () => toggleStat("month"), active: statFilter === "month", testId: "stat-completed-month" },
          ] : undefined}
          className="mb-4"
        />

        <div className="space-y-3">
          <Segmented<Segment>
            aria-label="Job status"
            value={statusFilter}
            onChange={changeSegment}
            options={[
              { value: "Active", label: "Active", testId: "tab-active" },
              { value: "Complete", label: "Completed", testId: "tab-complete" },
            ]}
          />
          <div className="relative md:max-w-sm">
            <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-ink-muted" aria-hidden />
            <Input
              type="search"
              placeholder="Search jobs or customers"
              aria-label="Search jobs"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="pl-9"
              data-testid="input-search-projects"
            />
          </div>

          {isLoading ? (
            <div className="space-y-2" aria-busy>
              {[1, 2, 3, 4].map((i) => <Skeleton key={i} className="h-16 w-full rounded-xl" />)}
            </div>
          ) : filtered.length === 0 ? (
            <EmptyState
              icon={Briefcase}
              title={statusFilter === "Active" ? "No active jobs" : "No completed jobs"}
              description={searchQuery || statFilter
                ? "Nothing matches. Try another search or clear the filter."
                : statusFilter === "Active"
                  ? "A job arrives here when a proposal is accepted, or when you start one with New job."
                  : "Jobs show here once they are marked complete."}
              onClearFilter={searchQuery || statFilter ? () => { setSearchQuery(""); setStatFilter(null); } : undefined}
              action={!searchQuery && !statFilter && statusFilter === "Active" ? (
                <Button onClick={() => setCreateDialogOpen(true)} data-testid="button-create-first-project"><Plus />New job</Button>
              ) : undefined}
              testId="empty-jobs"
            />
          ) : (
            <ListGroup testId="list-jobs">
              {filtered.map((project) => {
                const r = jobReadiness(project);
                const meta = [project.clientName, stageOf(project), shortDate(project.projectDate)].filter(Boolean).join(" · ");
                return (
                  <ListRow
                    key={project.id}
                    href={paths.get(project.id)!}
                    icon={Briefcase}
                    tone={r.tone}
                    title={<span title={project.name}>{project.name}</span>}
                    meta={meta || `${project.totalItems} items`}
                    chevron={false}
                    end={
                      <>
                        <StatusBadge tone={r.tone} testId={`badge-readiness-${project.id}`}>{r.label}</StatusBadge>
                        <JobRowMenu project={project} exportsEnabled={exportsEnabled} onDelete={() => setDeleting(project)} />
                      </>
                    }
                    testId={`card-project-${project.id}`}
                  />
                );
              })}
            </ListGroup>
          )}
        </div>
      </div>

      <CreateProjectDialog open={createDialogOpen} onOpenChange={setCreateDialogOpen} />

      <AlertDialog open={!!deleting} onOpenChange={(o) => !o && setDeleting(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete job</AlertDialogTitle>
            <AlertDialogDescription>
              Are you sure you want to delete "{deleting?.name}"? This will permanently remove the job's materials list and all its items. This action cannot be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => { if (deleting) deleteMutation.mutate(deleting); setDeleting(null); }}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              data-testid={deleting ? `button-confirm-delete-${deleting.id}` : undefined}
            >
              {deleteMutation.isPending ? "Deleting..." : "Delete"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

/** The row's "…" menu. It sits inside the row's link, so every click in it (and in its portalled menu, whose React
 *  events bubble back here) is kept from opening the job. */
function JobRowMenu({ project, exportsEnabled, onDelete }: { project: ProjectWithStats; exportsEnabled: boolean; onDelete: () => void }) {
  const { toast } = useToast();
  const keep = (e: MouseEvent) => { e.preventDefault(); e.stopPropagation(); };
  const retry = (failureCount: number, error: unknown) => failureCount < 1 && !(error instanceof Error && /^\d{3}:/.test(error.message));

  const setStatus = useMutation({
    mutationFn: async (status: "Complete" | "Active") => (await apiRequest("PATCH", `/api/projects/${project.id}`, { status })).json(),
    retry,
    retryDelay: 500,
    onSuccess: (_d, status) => {
      queryClient.invalidateQueries({ queryKey: ["/api/projects"] });
      toast(status === "Complete"
        ? { title: "Project marked complete", description: `"${project.name}" has been marked as complete` }
        : { title: "Project marked active", description: `"${project.name}" has been marked as active` });
    },
    onError: (_e, status) => toast({ title: status === "Complete" ? "Failed to mark complete" : "Failed to mark active", description: "There was an error updating the project", variant: "destructive" }),
  });

  const duplicate = useMutation({
    mutationFn: async () => (await apiRequest("POST", `/api/projects/${project.id}/duplicate`, { newName: `${project.name} (Copy)` })).json(),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/projects"] });
      toast({ title: "Project duplicated", description: `Created a copy of "${project.name}"` });
    },
    onError: () => toast({ title: "Failed to duplicate", description: "There was an error duplicating the project", variant: "destructive" }),
  });

  return (
    <span className="inline-flex" onClick={keep}>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <IconButton icon={MoreHorizontal} aria-label={`More actions for ${project.name}`} testId={`button-project-menu-${project.id}`} />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" onClick={(e) => e.stopPropagation()}>
          <DropdownMenuItem
            onClick={() => exportsEnabled && window.open(`/api/projects/projects/${project.id}/export/excel`, "_blank")}
            disabled={!exportsEnabled}
            title={exportsEnabled ? "Export project" : "Exports are disabled in Settings"}
            data-testid={`menu-export-${project.id}`}
          >
            <FileDown />Export
          </DropdownMenuItem>
          <DropdownMenuItem onClick={() => duplicate.mutate()} disabled={duplicate.isPending} data-testid={`menu-duplicate-${project.id}`}>
            <Copy />{duplicate.isPending ? "Duplicating..." : "Duplicate"}
          </DropdownMenuItem>
          {project.status !== "Complete" ? (
            <DropdownMenuItem onClick={() => setStatus.mutate("Complete")} disabled={setStatus.isPending} data-testid={`menu-mark-complete-${project.id}`}>
              <Check />{setStatus.isPending ? "Updating..." : "Mark complete"}
            </DropdownMenuItem>
          ) : (
            <DropdownMenuItem onClick={() => setStatus.mutate("Active")} disabled={setStatus.isPending} data-testid={`menu-mark-active-${project.id}`}>
              <RotateCcw />{setStatus.isPending ? "Updating..." : "Mark active"}
            </DropdownMenuItem>
          )}
          <DropdownMenuItem onClick={onDelete} className="text-destructive focus:text-destructive" data-testid={`menu-delete-${project.id}`}>
            <Trash2 />Delete
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </span>
  );
}
