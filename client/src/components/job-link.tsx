// "Job: <name> · <customer>" on a module's project page (SPN-005): links to the job hub (the CRM project),
// and lets admins pick or change the job. Self-contained (its own fetches), so it works inside every
// module app, whatever query client the module uses.
import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Briefcase, Link2, Search } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { ApiError, get, put } from '@/lib/api';
import { cn } from '@/lib/utils';
import type { JobLinkModule, JobRef } from '@shared/job-links';

interface LinkState { module: JobLinkModule; recordId: string; coreProjectId: string | null; job: JobRef | null; canEdit: boolean }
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

export function JobLink({ module, recordId, className }: { module: JobLinkModule; recordId: string | number | null | undefined; className?: string }) {
  const id = recordId === null || recordId === undefined ? '' : String(recordId);
  const key = ['job-link', module, id];
  const qc = useQueryClient();
  const { data, error } = useJobLink(module, id);
  const [open, setOpen] = useState(false);
  if (!id || error || !data) return null;
  const job = data.job;
  return (
    <div className={cn('flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-sm', className)} data-testid={`job-link-${module}`}>
      <Briefcase className="size-4 shrink-0 text-muted-foreground" aria-hidden />
      {job ? (
        <a
          href={`/projects/${job.id}`}
          onClick={(e) => { e.preventDefault(); goTo(`/projects/${job.id}`); }}
          className="min-w-0 truncate font-medium text-primary hover:underline"
          data-testid="link-job"
        >
          Job: {jobLabel(job)}
        </a>
      ) : (
        <span className="text-muted-foreground" data-testid="text-no-job">Not linked to a job</span>
      )}
      {data.canEdit && (
        <Button variant="ghost" size="sm" className="h-7 px-2" onClick={() => setOpen(true)} data-testid="button-change-job">
          <Link2 className="size-3.5" /> {job ? 'Change' : 'Link to job'}
        </Button>
      )}
      {open && (
        <JobPicker
          current={job}
          onClose={() => setOpen(false)}
          onPick={async (coreProjectId) => {
            const next = await put<LinkState>(`/api/jobs/links/${module}/${encodeURIComponent(id)}`, { coreProjectId });
            qc.setQueryData(key, { ...next, canEdit: data.canEdit });
            setOpen(false);
          }}
        />
      )}
    </div>
  );
}

export function JobPicker({ current, onClose, onPick }: { current: JobRef | null; onClose: () => void; onPick: (coreProjectId: string | null, job: JobRef | null) => Promise<void> }) {
  const [q, setQ] = useState('');
  const [rows, setRows] = useState<JobRow[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let live = true;
    const t = setTimeout(() => {
      const params = new URLSearchParams({ status: 'all' });
      if (q.trim()) params.set('q', q.trim());
      get<{ items: JobRow[] }>(`/api/crm/projects?${params}`).then((r) => live && setRows(r.items.slice(0, 20))).catch(() => live && setRows([]));
    }, 200);
    return () => { live = false; clearTimeout(t); };
  }, [q]);
  const pick = async (id: string | null) => {
    setBusy(true);
    setError(null);
    const row = id ? rows.find((r) => r.id === id) : null;
    const job: JobRef | null = row ? { id: row.id, name: row.name, number: row.number, customerId: null, customerName: row.customerName } : null;
    try { await onPick(id, job); } catch (err) { setError(err instanceof ApiError ? err.message : 'Not saved.'); } finally { setBusy(false); }
  };
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>Link to a job</DialogTitle>
          <DialogDescription>Jobs are the projects in Customers. {current ? `Now: ${jobLabel(current)}.` : ''}</DialogDescription>
        </DialogHeader>
        <div className="relative">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Job name, number or customer" className="pl-8" aria-label="Search jobs" data-testid="input-job-search" />
        </div>
        <div className="max-h-72 space-y-1 overflow-y-auto">
          {rows.map((r) => (
            <button
              key={r.id}
              disabled={busy}
              onClick={() => pick(r.id)}
              className={cn('hover-elevate w-full rounded-md border px-3 py-2 text-left text-sm', current?.id === r.id && 'border-primary')}
              data-testid={`option-job-${r.id}`}
            >
              <div className="font-medium">{r.name}</div>
              <div className="text-xs text-muted-foreground">{[r.customerName, r.status].filter(Boolean).join(' · ')}</div>
            </button>
          ))}
          {rows.length === 0 && <p className="py-6 text-center text-sm text-muted-foreground">No jobs{q ? ' match' : ''}.</p>}
        </div>
        {error && <p className="text-sm text-destructive">{error}</p>}
        <DialogFooter className="gap-2 sm:justify-between">
          {current ? <Button variant="outline" disabled={busy} onClick={() => pick(null)} data-testid="button-unlink-job">Remove link</Button> : <span />}
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
