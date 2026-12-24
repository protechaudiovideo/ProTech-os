import { PageTools } from '@/shell/PageTools';
// Rack Builder home (D-42): racks grouped by job and customer, with search. Old rack projects that could not be
// matched to a job are listed under "Not linked to a job" with a picker.
import { useEffect, useState } from 'react';
import { Link, useLocation } from 'wouter';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link2, Plus, Search } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { LoadError } from '@/components/load-error';
import { useToast } from '@/hooks/use-toast';
import { get, put } from '@/lib/api';
import { PageHeader } from '@/pages/main';
import { API, useRackAccess, type Home, type Job } from './api';
import { JobPicker, RackNav, RackRow } from './common';

function useDebounced<T>(value: T, ms = 250) {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

export default function HomePage() {
  const { canEdit } = useRackAccess();
  const [, navigate] = useLocation();
  const qc = useQueryClient();
  const { toast } = useToast();
  const [q, setQ] = useState('');
  const query = useDebounced(q.trim());
  const [picking, setPicking] = useState<null | { mode: 'new' } | { mode: 'link'; projectId: string; name: string }>(null);
  const { data, isLoading, error, refetch } = useQuery<Home>({ queryKey: ['rb-home', query], queryFn: () => get<Home>(`${API}/home${query ? `?q=${encodeURIComponent(query)}` : ''}`) });
  const link = useMutation({
    mutationFn: ({ projectId, job }: { projectId: string; job: Job }) => put(`${API}/projects/${projectId}/link`, { coreProjectId: job.id }),
    onSuccess: (_r, v) => {
      setPicking(null);
      void qc.invalidateQueries({ queryKey: ['rb-home'] });
      toast({ title: `Linked to ${v.job.name}` });
    },
    onError: (e: Error) => toast({ title: 'Could not link', description: e.message, variant: 'destructive' }),
  });
  const empty = !error && !isLoading && data && !data.jobs.length && !data.unlinked.length;

  return (
    <div className="mx-auto max-w-5xl">
      <PageHeader title="Racks" />
      <RackNav />
      <PageTools
        search={
          <div className="relative flex min-w-0 flex-1 items-center">
            <Search aria-hidden className="pointer-events-none absolute left-3 z-10 size-4 text-ink-muted" />
            <Input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search racks" className="min-w-0 pl-9" aria-label="Search racks" data-testid="input-rack-search" />
          </div>
        }
        action={canEdit && <Button size="sm" onClick={() => setPicking({ mode: 'new' })} data-testid="button-new-rack"><Plus /> New rack</Button>}
      />
      {isLoading && <p className="py-8 text-center text-sm text-muted-foreground">Loading…</p>}
      {error && <LoadError label="racks" error={error} retry={() => void refetch()} />}
      {empty && (
        <Card className="border-line shadow-card"><CardContent className="py-8 text-center text-small text-ink-muted">
          {query ? 'No racks match.' : canEdit ? 'No racks yet. Tap “New rack” and pick the job.' : 'No racks yet.'}
        </CardContent></Card>
      )}
      {/* Each job is a subtle section header (name, customer · number · address, Open job) over its racks as one grouped list. */}
      <div className="space-y-4">
        {data?.jobs.map(({ job, racks }) => (
          <section key={job.id} data-testid={`group-job-${job.id}`}>
            <div className="mb-1.5 flex items-start justify-between gap-2 px-1">
              <div className="min-w-0">
                <Link href={`/jobs/${job.id}`} className="text-[14px] font-semibold leading-[19px] text-ink hover:underline" data-testid={`link-job-${job.id}`}>{job.name}</Link>
                <p className="text-xs text-ink-muted">{[job.customerName, job.number, job.address].filter(Boolean).join(' · ')}</p>
              </div>
              <Button variant="ghost" size="sm" className="-mr-2 -mt-1 shrink-0 px-2 text-brand" onClick={() => navigate(`/jobs/${job.id}`)}>Open job</Button>
            </div>
            <div className="divide-y divide-line overflow-hidden rounded-xl border border-line bg-surface shadow-card">{racks.map((r) => <RackRow key={r.id} rack={r} />)}</div>
          </section>
        ))}
        {!!data?.unlinked.length && (
          <section>
            <h2 className="mt-6 px-1 text-small font-semibold text-ink-muted">Not linked to a job</h2>
            <p className="mb-2 px-1 text-xs text-ink-muted">Racks made before jobs were in ProTech OS that could not be matched automatically.</p>
            <div className="space-y-3">
              {data.unlinked.map(({ project, racks }) => (
                <section key={project.id} data-testid={`group-unlinked-${project.id}`}>
                  <div className="mb-1.5 flex items-start justify-between gap-2 px-1">
                    <div className="min-w-0">
                      <p className="text-[14px] font-semibold leading-[19px]">{project.name}</p>
                      <p className="text-xs text-ink-muted">{[project.clientName, project.dtoolsProjectNumber, project.jobAddress].filter(Boolean).join(' · ')}</p>
                    </div>
                    {canEdit && (
                      <Button variant="ghost" size="sm" className="-mr-2 -mt-1 shrink-0 px-2 text-brand" onClick={() => setPicking({ mode: 'link', projectId: project.id, name: project.name })} data-testid={`button-link-${project.id}`}>
                        <Link2 /> Link to job
                      </Button>
                    )}
                  </div>
                  <div className="divide-y divide-line overflow-hidden rounded-xl border border-line bg-surface shadow-card">{racks.map((r) => <RackRow key={r.id} rack={r} />)}</div>
                </section>
              ))}
            </div>
          </section>
        )}
      </div>
      <JobPicker
        open={!!picking}
        onOpenChange={(o) => !o && setPicking(null)}
        title={picking?.mode === 'link' ? `Link “${picking.name}” to a job` : 'New rack: pick the job'}
        description={picking?.mode === 'link' ? 'Its racks will be listed under that job.' : 'A rack always belongs to a job.'}
        busy={link.isPending}
        onPick={(job) => {
          if (picking?.mode === 'link') link.mutate({ projectId: picking.projectId, job });
          else navigate(`/jobs/${job.id}?new=1`);
        }}
      />
    </div>
  );
}
