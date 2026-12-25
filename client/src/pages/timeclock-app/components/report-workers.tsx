import { SearchSurface } from '@/components/ui/design-surface';
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useLocation } from "wouter";
import { ChevronDown, ChevronRight, Search, Star, Users } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { timeclockFetch } from "../lib/queryClient";
import { workerLabel, workerName, type WorkerIdentity } from "../lib/workers";

type Worker = WorkerIdentity & { id: string; isActive?: boolean };
type Preferences = { ids: string[] | null };
const path = "/api/report-workers";
const preferenceKey = (userId: string) => [path, userId];
const firstNames = [["alman", "almond", "almon", "almand"], ["mike", "michael"], ["julian"], ["jean", "gene"]];
const normalize = (value: string) => value.normalize("NFD").replace(/\p{M}/gu, "").trim().toLowerCase();

async function preferences(options: RequestInit): Promise<Preferences> {
  const response = await timeclockFetch(path, { cache: "no-store", ...options });
  if (!response.ok) throw new Error("Couldn’t access report favorites.");
  const data = await response.json();
  if (!options.method && (data?.ids === null || Array.isArray(data) && !data.length)) return { ids: null };
  if (!Array.isArray(data?.ids) || !data.ids.every((id: unknown) => typeof id === "string")) {
    throw new Error("Invalid report favorites.");
  }
  return { ids: data.ids };
}

function useReportWorkers(userId: string, workers: Worker[]) {
  const query = useQuery({
    queryKey: preferenceKey(userId),
    queryFn: ({ signal }) => preferences({ signal }),
    staleTime: 0,
    retry: false,
  });
  const active = workers.filter(worker => worker.isActive !== false)
    .sort((a, b) => workerName(a).localeCompare(workerName(b)));
  const byId = new Map(active.map(worker => [worker.id, worker]));
  // An explicitly empty list means the user cleared every favorite.
  const ids = query.data?.ids ?? firstNames.flatMap(names => active
    .filter(worker => names.includes(normalize(workerName(worker)).split(/[^a-z]/)[0]))
    .map(worker => worker.id));
  const favorites = Array.from(new Set(ids), id => byId.get(id)).filter((w): w is Worker => !!w);
  const selected = new Set(favorites.map(worker => worker.id));
  return { query, active, favorites, selected };
}

function WorkerSearch({ value, onChange }: { value: string; onChange: (search: string) => void }) {
  return (
    <SearchSurface variant="inline" className="relative">
      <Search aria-hidden className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
      <Input type="search" aria-label="Search workers" placeholder="Search workers" data-testid="report-worker-search"
        className="h-11 pl-9" value={value} onChange={event => onChange(event.target.value)} />
    </SearchSurface>
  );
}

export function ReportWorkerPicker({ userId, workers, onChoose }: {
  userId: string; workers: Worker[]; onChoose: (id: string) => void;
}) {
  const [, navigate] = useLocation();
  const { query, active, favorites, selected } = useReportWorkers(userId, workers);
  const [search, setSearch] = useState("");
  const others = active.filter(worker => !selected.has(worker.id));
  const matches = others.filter(worker => normalize(workerLabel(worker)).includes(normalize(search)));

  function choices(list: Worker[], label: string) {
    return (
      <ul aria-label={label} className="divide-y divide-line">
        {list.map(worker => (
          <li key={worker.id}>
            <button type="button" data-testid={`report-worker-${worker.id}`} onClick={() => onChoose(worker.id)}
              className="flex min-h-12 w-full items-center gap-3 rounded-lg px-2 py-2 text-left text-[15px] font-medium hover:bg-muted/50 focus-visible:outline-offset-[-2px]">
              <span aria-hidden className="grid size-8 shrink-0 place-items-center rounded-full bg-accent text-[13px] font-semibold uppercase text-accent-foreground">
                {workerName(worker).trim().split(/\s+/).slice(0, 2).map(word => word[0]).join("")}
              </span>
              <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{workerLabel(worker)}</span>
              <ChevronRight aria-hidden className="size-4 shrink-0 text-muted-foreground" />
            </button>
          </li>
        ))}
      </ul>
    );
  }

  return (
    <Dialog open onOpenChange={open => { if (!open) navigate("/"); }}>
      <DialogContent data-testid="report-worker-picker"
        onOpenAutoFocus={event => { event.preventDefault(); document.getElementById("report-worker-title")?.focus(); }} onInteractOutside={event => event.preventDefault()}
        className="max-w-sm grid-rows-[auto_minmax(0,1fr)_auto] gap-3 overflow-hidden p-4 sm:p-5">
        <DialogHeader>
          <DialogTitle id="report-worker-title" tabIndex={-1} style={{outline:"none"}}>Choose a worker</DialogTitle>
          <DialogDescription>Whose time would you like to review?</DialogDescription>
        </DialogHeader>
        <div className="min-w-0 space-y-2 overflow-y-auto overscroll-contain">
          {query.isLoading ? <p role="status" className="text-sm text-muted-foreground">Loading favorites…</p> : <>
            {query.isError && <p role="alert" className="text-sm text-muted-foreground">Couldn’t load your saved favorites.</p>}
            {favorites.length > 0 && choices(favorites, "Favorites")}
            {others.length > 0 && (
              <Collapsible defaultOpen={favorites.length === 0}>
                <CollapsibleTrigger data-testid="report-other-workers"
                  className="group flex min-h-11 w-full items-center justify-between gap-2 rounded-lg px-2 text-sm font-semibold text-brand hover:bg-muted/50 focus-visible:outline-offset-[-2px]">
                  {favorites.length ? "Other workers" : "Workers"}
                  <ChevronDown aria-hidden className="size-4 group-data-[state=open]:rotate-180" />
                </CollapsibleTrigger>
                <CollapsibleContent className="space-y-1">
                  <WorkerSearch value={search} onChange={setSearch} />
                  {matches.length ? choices(matches, "Workers") : <p role="status" className="px-2 py-3 text-sm text-muted-foreground">No matching workers.</p>}
                </CollapsibleContent>
              </Collapsible>
            )}
            {!active.length && <p className="text-sm text-muted-foreground">No active workers.</p>}
          </>}
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line pt-3">
          <Link href="/settings?section=reports" data-testid="link-report-favorites"
            className="inline-flex min-h-11 items-center gap-1.5 text-sm font-medium text-brand hover:underline">
            <Star aria-hidden className="size-4" />Edit favorites
          </Link>
          <Button type="button" variant="outline" data-testid="report-all-workers" className="min-h-11 px-3" onClick={() => onChoose("all")}>
            <Users />All workers
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function FavoriteList({ userId }: { userId: string }) {
  const client = useQueryClient();
  const roster = useQuery<Worker[]>({ queryKey: ["/api/time-adjustment/users"] });
  const { query, active, selected } = useReportWorkers(userId, roster.data ?? []);
  const [search, setSearch] = useState("");
  const save = useMutation({
    mutationFn: (ids: string[]) => preferences({
      method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ids }),
    }),
    onSuccess: data => client.setQueryData(preferenceKey(userId), data),
  });

  if (roster.isLoading || query.isLoading) return <p role="status" className="text-sm text-muted-foreground">Loading workers…</p>;
  if (roster.isError || query.isError) return (
    <p role="alert" className="text-sm">Couldn’t load report favorites.{" "}
      <button type="button" className="underline" onClick={() => { void roster.refetch(); void query.refetch(); }}>Try again</button>
    </p>
  );
  if (!active.length) return <p className="text-sm text-muted-foreground">No active workers.</p>;
  const matches = active.filter(worker => normalize(workerLabel(worker)).includes(normalize(search)));
  return (
    <div className="space-y-3">
      <p className="text-sm text-muted-foreground">Star workers to show them first when you open Reports. Changes save automatically for your account.</p>
      <WorkerSearch value={search} onChange={setSearch} />
      <ul aria-label="Report favorites" className="max-h-72 divide-y divide-line overflow-y-auto overscroll-contain">
        {matches.map(worker => {
          const favorite = selected.has(worker.id);
          return (
            <li key={worker.id}>
              <button type="button" aria-pressed={favorite} disabled={save.isPending} data-testid={`report-favorite-${worker.id}`}
                className="flex min-h-11 w-full items-center justify-between gap-3 rounded-lg px-2 py-2 text-left text-sm font-medium hover:bg-muted/50 focus-visible:outline-offset-[-2px]"
                onClick={() => {
                  const next = new Set(selected);
                  if (favorite) next.delete(worker.id);
                  else next.add(worker.id);
                  save.mutate([...next]);
                }}>
                <span className="min-w-0 [overflow-wrap:anywhere]">{workerLabel(worker)}</span>
                <Star aria-hidden className={favorite ? "size-5 shrink-0 fill-current text-brand" : "size-5 shrink-0 text-muted-foreground"} />
              </button>
            </li>
          );
        })}
      </ul>
      {!matches.length && <p className="text-sm text-muted-foreground">No matching workers.</p>}
      {save.isError && <p role="alert" className="text-sm text-destructive">Couldn’t save your favorites. Please try again.</p>}
      <div className="flex items-center justify-between gap-3 text-sm">
        <span role="status" className="text-muted-foreground">
          {save.isPending ? "Saving…" : `${selected.size} ${selected.size === 1 ? "favorite" : "favorites"}`}
        </span>
        <Link href="/admin/reports" className="inline-flex min-h-10 items-center gap-1 font-medium text-brand hover:underline">
          Open Reports<ChevronRight aria-hidden className="size-4" />
        </Link>
      </div>
    </div>
  );
}

export function ReportWorkerSettings({ userId, defaultOpen }: { userId: string; defaultOpen: boolean }) {
  return (
    <Card data-testid="card-report-workers">
      <Collapsible defaultOpen={defaultOpen}>
        <CollapsibleTrigger data-testid="toggle-report-workers"
          className="group flex w-full items-center gap-2 rounded-xl px-5 py-4 text-left font-semibold tracking-tight hover:bg-muted/40 focus-visible:outline-2 focus-visible:outline-ring">
          <Star aria-hidden className="size-4 shrink-0" />Report favorites
          <ChevronDown aria-hidden className="ml-auto size-4 shrink-0 text-muted-foreground transition-transform group-data-[state=open]:rotate-180" />
        </CollapsibleTrigger>
        <CollapsibleContent>
          <CardContent><FavoriteList userId={userId} /></CardContent>
        </CollapsibleContent>
      </Collapsible>
    </Card>
  );
}
