import { SearchField } from '@/components/ui/search-field';
import { Segmented } from "@/components/ds/segmented";
import { groupedRows } from "@/components/ui/collection-styles";
import { PageTools } from "@/shell/PageTools";
import { AlphabetIndex, compareNames } from '@/components/alphabet-index';
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link, useLocation, useSearch } from "wouter";
import { ArrowUpRight, Boxes, ChevronDown, ChevronLeft, ChevronRight, ClipboardList, FolderKanban, History, PackageCheck, type LucideIcon } from "lucide-react";
import type { ReservationOverview } from "@shared/inventory/reservation-overview";
import type { ItemWithReservation } from "@shared/inventory/reserved-items";
import type { WarehouseBoard, WarehouseTask } from "@shared/fulfillment";
import { get } from "@/lib/api";
import { cn } from "@/lib/utils";
import { EmptyState } from "@/components/ds/empty-state";
import { StatusBadge, type StatusTone } from "@/components/ds/status-badge";
import { LayoutRow, LayoutStack } from "@/components/ui/layout-stack";
import { StockLocationTabs } from "./inventory/stock-navigation";
import { ProjectStockDetail, jobPath, stockProjects, stockSummary, quantities, type ProjectView } from "./project-stock";
import { Button } from "@/components/ui/button";
import { queryClient } from "../lib/queryClient";
import { useShellUser } from "./project-connection";
import { ReservedItemRow } from "./inventory/reserved-item-row";

type Folder = ReservationOverview["folders"][number];
const enc = encodeURIComponent;
const folderPath = (f: Folder) => `/location/${enc(f.locationSlug || f.locationId)}/${enc(f.slug || f.id)}`;
const count = (n: number, noun: string) => `${n} ${noun}${n === 1 ? "" : "s"}`;
const row = "flex min-h-12 min-w-0 items-center gap-3 px-3 py-2 text-sm hover:bg-muted/50 active:bg-muted/70";
const disclosure = row + " cursor-pointer list-none [&::-webkit-details-marker]:hidden";
const arrow = "ml-auto size-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-180";

export function useReservations(projectId?: string, revision?: number, conflict?: string, enabled = true) {
  const user = useShellUser();
  const canView = !!user?.access.inventory && user.access.inventory !== "none";
  const projects = user?.access.projects ?? "none";
  return useQuery<Overview>({
    // Share fresh data across the two app routers without sharing it between users or access levels.
    queryKey: ["/api/reservation-overview", { projectId, conflict }, user?.id, projects, revision],
    enabled: enabled && canView && (!projectId || projects !== "none"),
    staleTime: 0,
    refetchOnWindowFocus: true,
    gcTime: 0,
  }, queryClient);
}

export function ReservationShortcut() {
  const { data, isError } = useReservations();
  return (
    <Link href="/reservations" data-testid="reservation-shortcut" className={row + " rounded-xl bg-card"}>
      <span className="grid size-9 shrink-0 place-items-center rounded-xl bg-primary/10 text-primary"><FolderKanban className="size-5" /></span>
      <span className="min-w-0 flex-1">
        <span className="block font-medium">Project reservations</span>
        <span className="block text-xs text-muted-foreground">
          {isError ? "Review stock" : !data ? "Checking reservations…" : stockSummary(data) || "No reserved stock"}
        </span>
      </span>
      <ChevronRight className="size-4 text-muted-foreground" />
    </Link>
  );
}

// Only show a link when the server verified a source item belonging to this job.
export function JobInventoryLink({ projectId, revision }: { projectId: string; revision: number }) {
  const { data, isError } = useReservations(projectId, revision);
  if (isError || !data?.connected) return null;
  const summary = stockSummary(data);
  if (!summary) return null;
  return (
    <Link href={`~/inventory/reservations?projectId=${enc(projectId)}`} data-testid="job-stock"
      className="inline-flex min-h-9 items-center gap-1.5 text-[13px] font-medium text-primary">
      <FolderKanban className="size-4 shrink-0" />
      Inventory · {summary}
      <ChevronRight className="size-3.5 shrink-0" />
    </Link>
  );
}

function FolderList({ folders }: { folders: Folder[] }) {
  return folders.map((f, i) => (
    <Link data-alpha-index={i} key={f.id} href={folderPath(f)} className={row} data-testid={`reservation-folder-${f.id}`}>
      <span className="min-w-0 flex-1">
        <span className="block break-words font-medium">{f.name}</span>
        <span className="block text-xs text-muted-foreground">
          {f.lineCount ? count(f.lineCount, "line") : "Empty"}
          {!!f.unknownCount && <span className="text-warn"> · {f.unknownCount} with unknown origin</span>}
        </span>
      </span>
      {!!f.lineCount && <span className="shrink-0 text-xs tabular-nums text-muted-foreground">{count(f.unitCount, "unit")}</span>}
      <ChevronRight className="size-4 shrink-0 text-muted-foreground" />
    </Link>
  ));
}

type Overview = ReservationOverview & { conflict?: { open: boolean; folderIds: string[] } };

const views = [
  { value: "reservations", label: "Reservations" },
  { value: "staging", label: "Staging" },
  { value: "history", label: "History" },
] as const;

function QueueLink({ href, name, meta, label, selected, icon: Icon, tone, testId }: {
  href: string;
  name: string;
  meta: string;
  label: string;
  selected: boolean;
  icon: LucideIcon;
  tone?: StatusTone;
  testId?: string;
}) {
  return (
    <div className={cn("border-b border-line @4xl/stock:rounded-surface @4xl/stock:border-0",
      selected && "@4xl/stock:bg-brand-soft @4xl/stock:text-brand-ink")}>
      <Button asChild surface="picker-row">
        <Link href={href} aria-current={selected ? "page" : undefined} data-testid={testId}>
          <Icon aria-hidden className="size-icon shrink-0 text-brand-ink" />
          <span className="min-w-0 flex-1">
            <span className="block text-row">{name}</span>
            {meta && <span className="block text-label text-ink-muted">{meta}</span>}
          </span>
          <StatusBadge tone={tone} dot={false} density="compact">{label}</StatusBadge>
          <ChevronRight aria-hidden className="size-icon shrink-0 text-ink-muted" />
        </Link>
      </Button>
    </div>
  );
}

function ExistingReservations({ folders, scoped }: { folders: Folder[]; scoped: boolean }) {
  return (
    <LayoutStack>
      <h2 className="text-title">Existing reservations</h2>
      {scoped && <p className="text-small text-ink-muted">Only this project’s units are counted. Shared locations may include other items.</p>}
      {folders.length > 0 && <>
        <p className="text-small text-ink-muted">Check the original stock location before returning items that were set aside.</p>
        <AlphabetIndex names={folders.map(f => f.name)}>
          <div className={groupedRows}><FolderList folders={folders} /></div>
        </AlphabetIndex>
      </>}
    </LayoutStack>
  );
}

function ProjectWorkspace({ data, projectId, params }: { data: Overview; projectId?: string; params: URLSearchParams }) {
  const [, navigate] = useLocation();
  const [query, setQuery] = useState("");
  const term = query.trim().toLowerCase();
  const matches = (name: string) => name.toLowerCase().includes(term);
  const access = useShellUser()?.access.projects;
  const connected = data.connected && !!access && access !== "none";
  const projects = connected ? stockProjects(data) : [];
  const requested = params.get("selected") || (projectId && projects[0]?.id);
  const current = projects.find(j => j.id === requested);
  const tab = params.get("view");
  // Follow a job when the last active line is staged or a staged unit is restored.
  const view: ProjectView = !connected ? "reservations" :
    current && quantities(current).complete ? "history" :
    tab === "staging" || (current && tab === "history") ? "staging" :
    tab === "history" ? "history" : "reservations";
  const label = views.find(option => option.value === view)!.label;
  const workspaceHref = (next: ProjectView, selected?: string, scoped = true) => {
    const search = new URLSearchParams();
    if (scoped && projectId) search.set("projectId", projectId);
    if (next !== "reservations") search.set("view", next);
    if (selected) search.set("selected", selected);
    return "/reservations" + (search.size ? "?" + search : "");
  };
  const jobs = projects.filter(j => quantities(j).complete === (view === "history"))
    .filter(j => matches(j.name) || [...j.review, ...j.reserved, ...j.staged].some(line =>
      matches([line.room, line.itemName, line.sku].join(" "))));
  const affected = data.folders.filter(f => data.conflict?.folderIds.includes(f.id));
  const folders = data.folders.filter(f => (f.lineCount || affected.includes(f)) &&
    (matches(f.name) || f.links.some(link => matches(link.projectName))))
    .sort((a, b) => Number(affected.includes(b)) - Number(affected.includes(a)) || compareNames(a.name, b.name));
  const legacy = view === "reservations" && !!folders.length;
  const held = folders.reduce((n, f) => n + f.unitCount, 0);
  const unknown = folders.reduce((n, f) => n + f.unknownCount, 0);
  const warehouse = useQuery({
    queryKey: ["/api/inventory/staging", ""],
    queryFn: () => get<WarehouseBoard>("/api/inventory/staging"),
    enabled: view === "staging" && !projectId,
    staleTime: 0, gcTime: 0,
  });
  const checks = new Map<string, WarehouseTask[]>();
  if (view === "staging" && !projectId) {
    for (const task of warehouse.data?.tasks ?? []) {
      if (!task.stockCheck || !matches([task.project, task.room, task.item].join(" "))) continue;
      if (jobs.some(j => j.id === task.projectId && [...j.review, ...j.reserved].some(line => line.projectItemId === task.itemId))) continue;
      const group = checks.get(task.projectId) ?? [];
      group.push(task);
      checks.set(task.projectId, group);
    }
  }
  const taskGroups = Array.from(checks.values());
  const autoSelect = jobs[0]?.id ?? (legacy ? "existing" : taskGroups.length ? "tasks:" + taskGroups[0]![0]!.projectId : undefined);
  const pick = data.conflict?.open && !requested && legacy ? "existing" : requested;
  const selectedJob = jobs.find(j => j.id === pick);
  const selectedTasks = taskGroups.find(group => "tasks:" + group[0]!.projectId === pick);
  const drilling = !!(selectedJob || selectedTasks || (legacy && (pick === "existing" || projectId)));
  const selected = drilling ? pick ?? "existing" : autoSelect;
  const job = jobs.find(j => j.id === selected);
  const tasks = taskGroups.find(group => "tasks:" + group[0]!.projectId === selected);
  const showSearch = !projectId && (!!term || projects.length + data.folders.filter(f => f.lineCount).length +
    (view === "staging" ? warehouse.data?.tasks?.length ?? 0 : 0) > 5);
  const roomLink = projectId ? "/staging?projectId=" + enc(projectId) : "/staging";
  const toolbar = drilling ? "hidden @4xl/stock:flex" : "";
  return (
    <LayoutStack space="section" className="py-3 [overflow-wrap:anywhere] @4xl/stock:py-4">
      {data.conflict && <div role="status" className="rounded-surface bg-card px-3 py-2 text-control">
        {data.conflict.open ? <>
          <p className="font-medium text-warn">Reserved stock conflict</p>
          <p className="text-ink-muted">No stock was deducted. {affected.length
            ? <>Review the reservation in <span className="text-ink">{affected.map(f => f.name).join(", ")}</span>.</>
            : "The original reservation is no longer set aside."}</p>
        </> : "This reservation conflict has been resolved."}
      </div>}
      {connected && <LayoutRow className={cn("justify-between", toolbar)}>
        <Segmented<ProjectView> aria-label="Project inventory" value={view} size="compact" fill={false} options={views}
          onChange={next => {
            setQuery("");
            navigate(workspaceHref(next, undefined, false));
          }} />
        {view === "staging" && <Button asChild variant="secondary" size="sm">
          <Link href={roomLink}><Boxes /> Receiving and staging</Link>
        </Button>}
      </LayoutRow>}
      {showSearch && <PageTools search={
        <SearchField inToolbar className="w-full" value={query} onChange={e => setQuery(e.target.value)}
          label="Find a project or item" placeholder="Find a project or item" />
      } />}
      {view === "staging" && !projectId && warehouse.isError &&
        <Button variant="link" size="inline" onClick={() => void warehouse.refetch()}>Couldn’t load warehouse checks. Retry</Button>}
      {!autoSelect && view === "staging" && warehouse.isLoading ?
        <p role="status" className="text-small text-ink-muted">Checking warehouse tasks…</p> :
      !autoSelect ?
        <EmptyState density="compact" icon={view === "history" ? History : FolderKanban}
          title={term ? "No matches" : view === "history" ? "No completed staging yet" :
            view === "staging" ? "Nothing to stage" : "No reservations"}
          description={term ? undefined : view === "history" ? "Projects move here when all their inventory has been staged." :
            connected ? "Mark a material as Inventory in Projects to request stock." : "No stock is currently set aside."}
          onClearFilter={term ? () => setQuery("") : undefined} /> :
      <div className="grid min-w-0 items-start gap-6 @4xl/stock:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
        <LayoutStack space="section" className={cn("min-w-0 @4xl/stock:border-r @4xl/stock:border-line @4xl/stock:pr-4", toolbar)}>
          {jobs.length > 0 && <div>
            <LayoutRow className="justify-between px-2 pb-2">
              <h2 className="text-row">{view === "history" ? "Completed" : view === "staging" ? "To stage" : "From inventory"}</h2>
              <span className="text-label text-ink-muted">{view === "reservations" && !jobs.some(j => j.rooms)
                ? count(jobs.reduce((n, j) => n + j.reserved.length + j.review.length, 0), "request") : count(jobs.length, "project")}</span>
            </LayoutRow>
            {jobs.map(j => {
              const meta = [...new Set([...j.reserved, ...j.review, ...j.staged].map(l => l.room).filter(Boolean))].join(" · ");
              const { reserved, moved } = quantities(j);
              const status = [reserved && reserved + " reserved", moved && moved + (j.rooms?.pulled ? " off shelf" : " staged")].filter(Boolean).join(" · ");
              return <QueueLink key={j.id} name={j.name} icon={view === "reservations" ? FolderKanban : PackageCheck}
                href={workspaceHref(view, j.id)} selected={j.id === selected} testId={"stock-project-" + j.id}
                meta={view === "reservations" ? meta || status : status || meta}
                label={j.review.length ? j.review.length + " to check" : view === "history" ? (j.rooms ? "Complete" : "Staged") : count(reserved, "unit")}
                tone={j.review.length ? "warn" : view === "history" ? "ok" : "info"} />;
            })}
          </div>}
          {legacy && <div>
            <h2 className="px-2 pb-2 text-row">Existing reservations</h2>
            <QueueLink name="Set aside" icon={Boxes} testId="stock-set-aside" selected={selected === "existing"}
              href={workspaceHref(view, "existing")}
              meta={[folders.length && count(folders.reduce((n, f) => n + f.lineCount, 0), "line"),
                unknown && unknown + " to check"].filter(Boolean).join(" · ")}
              label={count(held, "unit")} />
          </div>}
          {!!taskGroups.length && <div>
            <h2 className="px-2 pb-2 text-row">Stock checks</h2>
            {taskGroups.map(group => {
              const first = group[0]!;
              const id = "tasks:" + first.projectId;
              return <QueueLink key={id} icon={ClipboardList} selected={id === selected} href={workspaceHref(view, id)}
                name={first.project} meta={[...new Set(group.map(t => t.room).filter(Boolean))].join(" · ")}
                label={group.length + " to check"} tone="warn" />;
            })}
          </div>}
        </LayoutStack>
        {selected && <LayoutStack space="group" className={cn(!drilling && "hidden @4xl/stock:flex")}>
          {drilling && <div className="@4xl/stock:hidden">
            <Button asChild variant="link" size="inline">
              <Link href={workspaceHref(view, undefined, false)} replace><ChevronLeft />{label}</Link>
            </Button>
          </div>}
          {job && <ProjectStockDetail key={job.id} job={job} view={view} stagingHref={workspaceHref("staging", job.id)}
            keepSelection={() => { if (!requested) navigate(workspaceHref(view, job.id), { replace: true }); }} />}
          {job && projectId && folders.length > 0 &&
            <Button asChild size="sm" variant="ghost">
              <Link href={workspaceHref("reservations", "existing")}>Existing reservations <ChevronRight /></Link>
            </Button>}
          {selected === "existing" && <ExistingReservations folders={folders} scoped={!!projectId} />}
          {tasks && <>
            <h2 className="text-title">{tasks[0]!.project}</h2>
            <p className="text-small text-ink-muted">Check the exact part and quantity. Stock checks do not reserve items.</p>
            <div className={groupedRows}>
              {tasks.map((t, i) => <Link key={t.href + i} href={"~" + t.href} className={row}>
                <span className="min-w-0 flex-1">
                  <span className="block text-row">{t.item}</span>
                  <span className="text-label text-ink-muted">{[t.room, t.action].filter(Boolean).join(" · ")}</span>
                </span>
                <ChevronRight className="size-icon shrink-0 text-ink-muted" />
              </Link>)}
            </div>
          </>}
        </LayoutStack>}
      </div>}
    </LayoutStack>
  );
}

export function ReservationsPage() {
  const params = new URLSearchParams(useSearch());
  const requested = params.get("projectId") || undefined;
  const access = useShellUser()?.access.projects;
  const projectId = access && access !== "none" ? requested : undefined;
  const { data, isError, refetch } = useReservations(projectId, undefined, requested ? undefined : params.get("conflict") || undefined);
  if (requested && !projectId) return <Link data-no-edge-swipe="" className="p-4 text-primary" href="/">Back to Inventory</Link>;
  return (
    <div className="@container/stock min-w-0 px-4 pb-24 sm:px-6" data-testid="reservation-directory">
      <div className="sticky top-[var(--shell-header-height)] z-20 flex flex-wrap items-center gap-x-2 border-b border-border bg-background @5xl/stock:flex-nowrap">
        <StockLocationTabs active="projects" />
      </div>
      {isError ? <Button type="button" variant="link" size="row" inset="flush" onClick={() => void refetch()}>Couldn’t load reservations. Retry</Button>
        : !data ? <p role="status" className="py-3 text-small text-ink-muted">Checking reservations…</p>
        : <ProjectWorkspace key={projectId} data={data} projectId={projectId} params={params} />}
    </div>
  );
}

export function ReservationFolderHeading({ folderId }: { folderId: string }) {
  const { data, isError } = useReservations();
  const folder = data?.folders.find(f => f.id === folderId);
  if (!folder || isError) return null;
  const unlinked = folder.lineCount - folder.links.reduce((n, link) => n + link.lineCount, 0);
  return (
    <section aria-label="Reservation summary" className={groupedRows}>
      <div className="px-3 py-2 text-[13px] text-muted-foreground">
        <span className="font-medium text-foreground">{count(folder.unitCount, "unit")} reserved</span> · {count(folder.lineCount, "line")}
        {data?.connected && !!unlinked && <span> · {unlinked} without an active project link</span>}
      </div>
      {folder.links.map(link => (
        <Link key={link.projectId} href={jobPath(link.projectId)} data-testid={`open-job-${link.projectId}`} className={row + " text-primary"}>
          <span className="min-w-0 flex-1 break-words">Open project · {link.projectName}</span>
          {folder.links.length > 1 && <span className="shrink-0 text-xs">{count(link.lineCount, "line")}</span>}
          <ArrowUpRight className="size-4 shrink-0" />
        </Link>
      ))}
    </section>
  );
}

// Use the actual folder ID so two jobs with the same display name remain separate.
export function ReservedByProject({ items }: { items: ItemWithReservation[] }) {
  const groups = new Map<string, ItemWithReservation[]>();
  for (const item of items) {
    const key = item.reservedProjectFolderId ?? item.folderId;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(item);
  }
  return (
    <section className="space-y-2" aria-labelledby="reserved-project-items-heading">
      <h2 id="reserved-project-items-heading" className="text-sm font-semibold">Reserved for projects</h2>
      <div className={groupedRows}>
        {Array.from(groups, ([id, lines]) => {
          const first = lines[0]!;
          const units = lines.reduce((sum, line) => sum + (line.reservedQuantity ?? line.quantity ?? 0), 0);
          return (
            <details key={id} className="group">
              <summary className={disclosure}>
                <span className="min-w-0 flex-1 break-words font-medium">{first.reservedProjectName || "Project"}</span>
                <span className="shrink-0 text-xs text-muted-foreground">{count(units, "unit")}</span>
                <ChevronDown className={arrow} />
              </summary>
              {lines.map(item => <ReservedItemRow key={item.id} item={item} inProjectFolder compact />)}
              {first.reservedLink && <Link href={first.reservedLink} className={row + " text-primary"}>Open reservation folder <ChevronRight className="size-4" /></Link>}
            </details>
          );
        })}
      </div>
    </section>
  );
}
