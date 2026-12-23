import { AlphabetIndex, compareNames } from '@/components/alphabet-index';
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link, useSearch } from "wouter";
import { ArrowUpRight, Boxes, ChevronDown, ArrowLeft, ChevronRight, FolderKanban, Search } from "lucide-react";
import type { ReservationOverview } from "@shared/inventory/reservation-overview";
import { isProjectsLocation, type ItemWithReservation } from "@shared/inventory/reserved-items";
import type { Location } from "@shared/schema/inventory";
import { Input } from "@/components/ui/input";
import { queryClient } from "../lib/queryClient";
import { useShellUser } from "./project-connection";
import { ReservedItemRow } from "./inventory/reserved-item-row";

type Folder = ReservationOverview["folders"][number];
type Line = ReservationOverview["pending"][number];
const enc = encodeURIComponent;
const folderPath = (f: Folder) => `/location/${enc(f.locationSlug || f.locationId)}/${enc(f.slug || f.id)}`;
const jobPath = (id: string) => `~/jobs/projects/${enc(id)}`;
const count = (n: number, noun: string) => `${n} ${noun}${n === 1 ? "" : "s"}`;
const row = "flex min-h-12 min-w-0 items-center gap-3 px-3 py-2 text-sm hover:bg-muted/50 active:bg-muted/70";
const panel = "divide-y divide-border/60 overflow-hidden rounded-xl bg-card";
const disclosure = row + " cursor-pointer list-none [&::-webkit-details-marker]:hidden";
const arrow = "ml-auto size-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-180";

function useReservations(projectId?: string, revision?: number, conflict?: string) {
  const user = useShellUser();
  const canView = !!user?.access.inventory && user.access.inventory !== "none";
  const projects = user?.access.projects ?? "none";
  return useQuery<ReservationOverview & { conflict?: { open: boolean; folderIds: string[] } }>({
    // Share fresh data across the two app routers without sharing it between users or access levels.
    queryKey: ["/api/reservation-overview", { projectId, conflict }, user?.id, projects, revision],
    enabled: canView && (!projectId || projects !== "none"),
    staleTime: 0,
    refetchOnWindowFocus: true,
    gcTime: 0,
  }, queryClient);
}

export function ReservationShortcut() {
  const { data, isError } = useReservations();
  const held = data ? data.folders.reduce((n,f) => n + f.unitCount, 0) + (data.roomStock??[]).reduce((n,r) => n + r.reserved + r.pulled,0) : undefined;
  const waiting = data?.pending.reduce((n, line) => n + line.quantity, 0);
  return (
    <Link href="/reservations" data-testid="reservation-shortcut" className={row + " rounded-xl bg-card"}>
      <span className="grid size-9 shrink-0 place-items-center rounded-xl bg-primary/10 text-primary"><FolderKanban className="size-5" /></span>
      <span className="min-w-0 flex-1">
        <span className="block font-medium">Project reservations</span>
        <span className="block text-xs text-muted-foreground">
          {isError ? "Review project folders" : held === undefined ? "Checking reservations…" :
            [held ? count(held, "unit") + " reserved" : "No reserved stock", waiting ? waiting + " to pull" : null].filter(Boolean).join(" · ")}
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
  const units = data.folders.reduce((sum, f) => sum + f.unitCount, 0) + (data.roomStock??[]).reduce((n,r) => n + r.reserved + r.pulled,0);
  const waiting = data.pending.reduce((sum, line) => sum + line.quantity, 0);
  if (!data.folders.length && !waiting && !units) return null;
  return (
    <Link href={`~/inventory/reservations?projectId=${enc(projectId)}`} data-testid="job-stock"
      className="inline-flex min-h-9 items-center gap-1.5 text-[13px] font-medium text-primary">
      <FolderKanban className="size-4 shrink-0" />
      Inventory · {[units ? units + " reserved" : null, waiting ? waiting + " to pull" : null].filter(Boolean).join(" · ")}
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

function PullList({ jobs }: { jobs: Line[][] }) {
  return jobs.map((lines, i) => {
    const job = lines[0]!;
    return (
      <details data-alpha-index={i} key={job.projectId} className="group" open={jobs.length === 1}>
        <summary className={disclosure}>
          <span className="min-w-0 flex-1 break-words font-medium">{job.projectName}</span>
          <span className="shrink-0 text-right text-xs text-muted-foreground">
            <span className="block font-medium text-foreground">{count(lines.reduce((n, l) => n + l.quantity, 0), "unit")}</span>
            {count(lines.length, "line")}
          </span>
          <ChevronDown className={arrow} />
        </summary>
        <ul className="mx-3 divide-y divide-border/50 border-y border-border/60">
          {lines.map(line => <li className="flex justify-between gap-2 py-2 text-sm" key={line.projectItemId}>
            <span className="min-w-0 break-words">{line.itemName || "Unnamed item"}</span>
            <span className="shrink-0 tabular-nums">{count(line.quantity, "unit")}</span>
          </li>)}
        </ul>
        <Link href={jobPath(job.projectId)} className={row + " text-primary"}>Open project <ArrowUpRight className="size-4" /></Link>
      </details>
    );
  });
}

export function ReservationsPage() {
  const params = new URLSearchParams(useSearch());
  const requested = params.get("projectId") || undefined;
  const access = useShellUser()?.access.projects;
  const projectId = access && access !== "none" ? requested : undefined;
  const { data, isError, refetch } = useReservations(projectId, undefined, requested ? undefined : params.get("conflict") || undefined);
  const affected = data?.folders.filter(folder => data.conflict?.folderIds.includes(folder.id)) ?? [];
  const { data: locations = [] } = useQuery<Location[]>({ queryKey: ["/api/locations"] });
  const [query, setQuery] = useState("");
  const [tab, setTab] = useState<"reserved" | "pull">();
  const active = data?.folders.filter(f => f.lineCount > 0) ?? [];
  const empty = data?.folders.filter(f => !f.lineCount) ?? [];
  const pending = new Map<string, Line[]>();
  for (const line of data?.pending ?? []) {
    if (!pending.has(line.projectId)) pending.set(line.projectId, []);
    pending.get(line.projectId)!.push(line);
  }
  const byName = (a: Folder, b: Folder) => compareNames(a.name, b.name);
  const jobs = [...pending.values()].sort((a, b) => compareNames(a[0]!.projectName, b[0]!.projectName));
  const projectName = projectId && (jobs[0]?.[0]?.projectName || active[0]?.links[0]?.projectName || data?.roomStock?.[0]?.projectName);
  const roomStock = data?.roomStock ?? [];
  const reservedUnits = active.reduce((n, f) => n + f.unitCount, 0) + roomStock.reduce((n,r) => n+r.reserved+r.pulled,0);
  const pullUnits = data?.pending.reduce((n, line) => n + line.quantity, 0) ?? 0;
  const showPull = !!data?.connected && (tab ? tab === "pull" : !active.length && !roomStock.length && !!jobs.length);
  const term = query.trim().toLowerCase();
  const matches = (value: string) => value.toLowerCase().includes(term);
  const held = active.filter(f => matches(f.name) || f.links.some(link => matches(link.projectName))).sort(byName);
  const waiting = jobs.filter(lines => matches(lines[0]!.projectName));
  const heldRooms = roomStock.filter(r=>matches(r.projectName));
  const unused = empty.filter(f => matches(f.name)).sort(byName);
  if (requested && !projectId) return <Link data-no-edge-swipe="" className="p-4 text-primary" href="/inventory">Back to Inventory</Link>;
  return (
    <div className="mx-auto w-full max-w-3xl space-y-3 px-4 py-3 lg:px-6" data-testid="reservation-directory">
      <div>
        <Link data-no-edge-swipe="" href={projectName ? jobPath(projectId!) : "/inventory"} className="-ml-1 inline-flex min-h-9 max-md:min-h-11 items-center text-sm text-primary">
          <ArrowLeft className="size-4" /> {projectName ? "Back to project" : "Inventory"}
        </Link>
        <h1 className="break-words font-heading text-xl font-semibold tracking-tight">{projectName || "Project reservations"}</h1>
      </div>
      {isError ? <button className="min-h-11 text-sm text-primary" onClick={() => void refetch()}>Couldn’t load reservations. Retry</button>
        : !data ? <p role="status" className="text-sm text-muted-foreground">Checking reservations…</p>
        : <>
          {data.conflict && <div role="status" className="rounded-xl bg-card px-3 py-2 text-sm">
            {data.conflict.open ? <>
              <p className="font-medium text-warn">Reserved stock conflict</p>
              <p className="text-muted-foreground">No stock was deducted. {affected.length
                ? <>Review the reservation in <span className="break-words text-foreground">{affected.map(f => f.name).join(", ")}</span>.</>
                : "The original reservation is no longer in a project folder."}</p>
            </> : "This reservation conflict has been resolved."}
          </div>}
          {data.connected && access && access !== "none" &&
            <Link href={projectId ? `/staging?projectId=${enc(projectId)}` : "/staging"} className={row + " rounded-xl bg-card py-3"}>
              <Boxes className="size-5 shrink-0 text-primary" />
              <span className="min-w-0 flex-1">
                <span className="block font-medium">Receiving and staging</span>
                <span className="block text-xs text-muted-foreground">Reserve stock by room, inspect deliveries and load the van.</span>
              </span>
              <ChevronRight className="size-4 text-muted-foreground" />
            </Link>}
          {data.connected && <div role="group" aria-label="Project stock" className="flex rounded-xl bg-muted p-1">
            {(["reserved", "pull"] as const).map(key => <button key={key}
              aria-pressed={key === "pull" ? showPull : !showPull}
              onClick={() => setTab(key)}
              className="min-h-10 flex-1 rounded-lg text-sm font-medium text-muted-foreground aria-pressed:bg-background aria-pressed:text-foreground aria-pressed:shadow-sm">
              {key === "pull" ? "To pull" : "Reserved"} <span className="ml-1 tabular-nums">{count(key === "pull" ? pullUnits : reservedUnits, "unit")}</span>
            </button>)}
          </div>}
          {!projectId && active.length + jobs.length + empty.length + roomStock.length > 5 && <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-3 size-4 text-muted-foreground" />
            <Input value={query} onChange={e => setQuery(e.target.value)} type="search" aria-label="Find a project" placeholder="Find a project" className="h-10 rounded-xl pl-9"/>
          </div>}
          <p className="text-[13px] leading-5 text-muted-foreground">
            {showPull ? "Requested in Projects. Check stock before pulling." :
              projectId ? "Only this project’s units are counted. Shared folders may include other items." :
              "Reserved stock is unavailable for other jobs."}
          </p>
          {!showPull && heldRooms.length > 0 && <div className={panel}>
            {heldRooms.map(r=><Link key={r.projectId} href={`/staging?projectId=${enc(r.projectId)}`} className={row}>
              <Boxes className="size-4 text-muted-foreground" />
              <span className="min-w-0 flex-1 break-words font-medium">{r.projectName}</span>
              <span className="text-xs text-muted-foreground">{[r.reserved ? r.reserved+" held" : null, r.pulled ? r.pulled+" in custody" : null].filter(Boolean).join(" · ")}</span>
              <ChevronRight className="size-4 text-muted-foreground" />
            </Link>)}
          </div>}
          <AlphabetIndex names={showPull ? waiting.map(lines => lines[0]!.projectName) : held.map(f => f.name)}>
          <div className={panel}>
            {showPull ? <PullList jobs={waiting} /> : <FolderList folders={held} />}
            {!(showPull ? waiting.length : held.length + heldRooms.length) && <p className="p-4 text-sm text-muted-foreground">
              {term ? "No matches in this list." : showPull ? "Nothing waiting to be pulled." : projectId ? "No linked reservations." : "No stock reserved."}
            </p>}
          </div>
          </AlphabetIndex>
          {!showPull && !!unused.length && <details className={panel + " group"} open={!!term}>
            <summary className={disclosure}>Empty folders ({unused.length}) <ChevronDown className={arrow} /></summary>
            <FolderList folders={unused} />
          </details>}
        </>}
      {!projectId && !showPull && locations.filter(l => isProjectsLocation(l.name)).map(loc =>
        <Link key={loc.id} href={`/location/${enc(loc.slug || loc.id)}`} data-testid={`card-location-${loc.id}`} className="inline-flex min-h-11 items-center gap-1 text-sm text-primary">
          Browse folders <ChevronRight className="size-4" />
        </Link>)}
    </div>
  );
}

export function ReservationFolderHeading({ folderId }: { folderId: string }) {
  const { data, isError } = useReservations();
  const folder = data?.folders.find(f => f.id === folderId);
  if (!folder || isError) return null;
  const unlinked = folder.lineCount - folder.links.reduce((n, link) => n + link.lineCount, 0);
  return (
    <section aria-label="Reservation summary" className={panel}>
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
      <div className={panel}>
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
