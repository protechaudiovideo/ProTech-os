// "Job: <name> · <customer>" on a module's project page (SPN-005): links to the job hub (the CRM project),
// and lets admins pick or change the job. Self-contained (its own fetches), so it works inside every
// module app, whatever query client the module uses.
import { useEffect, useId, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Briefcase, Check, Link2, Search } from 'lucide-react';
import { LoadError } from '@/components/load-error';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { ApiError, get, put } from '@/lib/api';
import { useToast } from '@/hooks/use-toast';
import { cn } from '@/lib/utils';
import type { JobLinkModule, JobRef } from '@shared/job-links';

interface LinkState { historyOfId?: string | null; module: JobLinkModule; recordId: string; coreProjectId: string | null; job: JobRef | null; canEdit: boolean }
interface JobRow { id: string; name: string; number: string | null; customerName: string | null; status: string }

export function jobLabel(job: Pick<JobRef, 'name' | 'customerName'>) {
  return job.customerName ? `${job.name} · ${job.customerName}` : job.name;
}

/** Use the full path when the module runs under a nested router (wouter base), so the link leaves the module. */
function goTo(href: string) {
  window.history.pushState(null, '', href);
  window.dispatchEvent(new PopStateEvent('popstate'));
}

export function useJobLink(module: JobLinkModule, id: string) {
  return useQuery<LinkState>({
    queryKey: ['job-link', module, id],
    queryFn: () => get<LinkState>(`/api/jobs/links/${module}/${encodeURIComponent(id)}`),
    enabled: !!id,
    staleTime: 30_000,
    // Re-check the destination when returning to a project's Photos shortcut.
    refetchOnMount: module === 'projects' ? 'always' : true,
  });
}

export function JobLink({ module, recordId, className, projectDetails = false }: {
  module: JobLinkModule;
  recordId: string | number | null | undefined;
  className?: string;
  projectDetails?: boolean;
}) {
  const id = recordId === null || recordId === undefined ? '' : String(recordId);
  const key = ['job-link', module, id];
  const qc = useQueryClient();
  const { data, error } = useJobLink(module, id);
  const { toast } = useToast();
  // Remember the destination the person saw, even if a refetch finishes during the choice.
  const [editing, setEditing] = useState<LinkState | null>(null);
  if (!id || error || !data) return null;
  const job = data.job;
  const canChange = data.canEdit && !data.historyOfId;
  return (
    <div className={cn('flex min-w-0 items-center gap-2 text-sm', className)} data-testid={`job-link-${module}`}>
      {!projectDetails && <Briefcase className="size-4 shrink-0 text-muted-foreground" aria-hidden />}
      {job ? (
        <a
          href={`/projects/${job.id}`}
          onClick={(e) => { e.preventDefault(); goTo(`/projects/${job.id}`); }}
          className={cn("min-w-0 font-medium text-primary hover:underline", !projectDetails && "truncate")}
          data-tap={projectDetails ? "inline" : undefined}
          title={jobLabel(job)}
          data-testid="link-job"
        >
          {projectDetails ? "Project Details" : `Job: ${jobLabel(job)}`}
        </a>
      ) : !(projectDetails && canChange) && (
        <span className="text-muted-foreground" data-testid="text-no-job">Not linked to a job</span>
      )}
      {canChange && (projectDetails ? (
        <Button surface="cell" type="button" className="inline-flex shrink-0 items-center gap-1"
          data-tap="inline" aria-label={job ? "Change linked job" : "Link to job"} title={job ? "Change linked job" : undefined}
          onClick={() => setEditing(data)} data-testid="button-change-job">
          <Link2 className="size-icon" aria-hidden />{!job && "Link to job"}
        </Button>
      ) : (
        <Button variant="ghost" size="sm" inset="compact" className="shrink-0" onClick={() => setEditing(data)} data-testid="button-change-job">
          <Link2 className="size-3.5" /> {job ? 'Change' : 'Link to job'}
        </Button>
      ))}
      {canChange && editing?.module === module && editing.recordId === id && (
        <JobPicker
          current={editing.job}
          onClose={() => setEditing(null)}
          onPick={async (coreProjectId) => {
            try {
              const next = await put<LinkState>(`/api/jobs/links/${module}/${encodeURIComponent(id)}`, {
                coreProjectId, ...(module === 'projects' && { expectedCoreProjectId: editing.coreProjectId }),
              });
              qc.setQueryData(key, { ...next, canEdit: data.canEdit });
              setEditing(null);
            } catch (err) {
              if (!(err instanceof ApiError) || err.status !== 409) throw err;
              setEditing(null);
              toast({ title: 'Link not changed', description: err.message, variant: 'destructive' });
              await qc.invalidateQueries({ queryKey: key });
            }
            void qc.invalidateQueries({ queryKey: ['/api/jobs/link-review/items'] });
            const affected = [coreProjectId, editing.coreProjectId].filter(Boolean);
            void qc.invalidateQueries({ predicate: q => affected.some(jobId =>
              [`/api/lifecycle/jobs/${jobId}`, `/api/jobs/${jobId}`].some(prefix => String(q.queryKey[0]).startsWith(prefix)),
            ) });
          }}
        />
      )}
    </div>
  );
}

export function JobPicker({ current, onClose, onPick }: { current: JobRef | null; onClose: () => void; onPick: (coreProjectId: string | null, job: JobRef | null) => Promise<void> }) {
  const opener = useRef<HTMLElement | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const listId = useId();
  const [pendingHeight, setPendingHeight] = useState<number>();
  const [q, setQ] = useState('');
  const [term, setTerm] = useState<string | null>(null);
  const [active, setActive] = useState(-1);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setTerm(q.trim()), 200);
    return () => clearTimeout(t);
  }, [q]);
  const waiting = term !== q.trim();
  const matches = useQuery({
    queryKey: ['job-picker', term],
    enabled: !waiting,
    retry: false,
    gcTime: 0,
    refetchOnWindowFocus: false,
    queryFn: () => {
      const params = new URLSearchParams({ status: 'all' });
      if (term) params.set('q', term);
      return get<{ items: JobRow[] }>(`/api/crm/projects?${params}`);
    },
  });
  // Never allow a click or Enter on the previous query during the debounce.
  const loading = waiting || matches.isPending;
  const rows = loading || matches.isError ? [] : matches.data.items.slice(0, 20);
  const activeId = rows[active] ? `${listId}-${active}` : undefined;
  useEffect(() => {
    if (activeId) document.getElementById(activeId)?.scrollIntoView({ block: 'nearest' });
  }, [activeId]);
  const pick = async (id: string | null) => {
    setBusy(true);
    setError(null);
    const row = id ? rows.find((r) => r.id === id) : null;
    const job: JobRef | null = row ? { id: row.id, name: row.name, number: row.number, customerId: null, customerName: row.customerName } : null;
    try { await onPick(id, job); } catch (err) { setError(err instanceof ApiError ? err.message : 'Not saved.'); } finally { setBusy(false); }
  };
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        className="max-w-lg"
        onOpenAutoFocus={() => {
          // The picker also opens inside a save dialog, without a DialogTrigger.
          if (document.activeElement instanceof HTMLElement) opener.current = document.activeElement;
        }}
        onCloseAutoFocus={(event) => {
          if (!opener.current?.isConnected) return;
          event.preventDefault();
          opener.current.focus({ preventScroll: true });
        }}
      >
        <DialogHeader>
          <DialogTitle>Link to a job</DialogTitle>
          <DialogDescription>Jobs are the projects in Clients. {current ? `Now: ${jobLabel(current)}.` : ''}</DialogDescription>
        </DialogHeader>
        <div className="relative">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            ref={input} value={q} placeholder="Job name, number or customer" className="pl-8"
            aria-label="Search jobs" data-testid="input-job-search" role="combobox" aria-autocomplete="list"
            aria-expanded={!!rows.length} aria-controls={rows.length ? listId : undefined} aria-activedescendant={activeId}
            onChange={(e) => {
              // Keep the centered dialog steady while replacing stale options.
              if (!loading) setPendingHeight(list.current?.clientHeight);
              setQ(e.target.value);
              setActive(-1);
            }}
            onBlur={() => setActive(-1)}
            onKeyDown={(e) => {
              if (busy || !rows.length || e.nativeEvent.isComposing) return;
              if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                e.preventDefault();
                setActive(i => e.key === 'ArrowDown' ? (i + 1) % rows.length : (i <= 0 ? rows.length : i) - 1);
              } else if (e.key === 'Enter' && rows[active]) {
                e.preventDefault();
                void pick(rows[active].id);
              }
            }}
          />
        </div>
        {rows.length ? (
          <div ref={list} id={listId} role="listbox" aria-label="Matching jobs" tabIndex={-1} className="max-h-72 overflow-y-auto">
            {rows.map((r, i) => (
              <Button surface="result"
                key={r.id} id={`${listId}-${i}`} type="button" role="option" tabIndex={-1}
                aria-selected={current?.id === r.id} data-highlighted={active === i ? '' : undefined}
                disabled={busy}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => pick(r.id)}
                className={cn('justify-between', active === i && 'ring-1 ring-inset ring-brand')}
                data-testid={`option-job-${r.id}`}
              >
                <span className="min-w-0 [overflow-wrap:anywhere]">
                  <span className="block font-medium">{r.name}</span>
                  <span className="block text-small text-ink-muted">{[r.number, r.customerName, r.status].filter(Boolean).join(' · ')}</span>
                </span>
                {current?.id === r.id && <Check aria-hidden className="shrink-0 text-brand-ink" />}
              </Button>
            ))}
          </div>
        ) : !loading && matches.isError ? (
          <LoadError label="jobs" error={matches.error} retry={() => { setPendingHeight(undefined); input.current?.focus(); void matches.refetch(); }} />
        ) : (
          <p role="status" className="grid place-items-center py-6 text-sm text-muted-foreground" style={{ minHeight: loading ? pendingHeight : undefined }}>
            {loading ? 'Searching…' : q.trim() ? 'No jobs match.' : 'No jobs.'}
          </p>
        )}
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        <DialogFooter className="gap-2 sm:justify-between">
          {current ? <Button variant="outline" size="row" disabled={busy} onClick={() => pick(null)} data-testid="button-unlink-job">Remove link</Button> : <span />}
          <Button variant="ghost" size="row" onClick={onClose}>Cancel</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
