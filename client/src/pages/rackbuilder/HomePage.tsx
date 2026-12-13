// Rack Builder home (D-42): racks grouped by job and customer, with search. Old rack projects that could not be
// matched to a job are listed under "Not linked to a job" with a picker.
import { useEffect, useState } from 'react';
import { Link, useLocation } from 'wouter';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link2, Plus, Search } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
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
  const { data, isLoading } = useQuery<Home>({ queryKey: ['rb-home', query], queryFn: () => get<Home>(`${API}/home${query ? `?q=${encodeURIComponent(query)}` : ''}`) });
  const link = useMutation({
    mutationFn: ({ projectId, job }: { projectId: string; job: Job }) => put(`${API}/projects/${projectId}/link`, { coreProjectId: job.id }),
    onSuccess: (_r, v) => {
      setPicking(null);
      void qc.invalidateQueries({ queryKey: ['rb-home'] });
      toast({ title: `Linked to ${v.job.name}` });
    },
    onError: (e: Error) => toast({ title: 'Could not link', description: e.message, variant: 'destructive' }),
  });
  const empty = !isLoading && data && !data.jobs.length && !data.unlinked.length;

  return (
    <div className="mx-auto max-w-5xl">
      <PageHeader title="Rack Builder" description="Rack elevations for each job: build, lock for install and print."
        actions={canEdit ? <Button onClick={() => setPicking({ mode: 'new' })} data-testid="button-new-rack"><Plus /> New rack</Button> : null} />
      <RackNav />
      <div className="relative mb-4">
        <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
        <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Job, customer, number or rack" className="pl-8" aria-label="Search racks" data-testid="input-rack-search" />
      </div>
      {isLoading && <p className="py-8 text-center text-sm text-muted-foreground">Loading…</p>}
      {empty && (
        <Card><CardContent className="py-10 text-center text-sm text-muted-foreground">
          {query ? 'No racks match.' : canEdit ? 'No racks yet. Tap “New rack” and pick the job.' : 'No racks yet.'}
        </CardContent></Card>
      )}
      <div className="space-y-4">
        {data?.jobs.map(({ job, racks }) => (
          <Card key={job.id} data-testid={`group-job-${job.id}`}>
            <div className="flex flex-wrap items-start justify-between gap-2 border-b px-4 py-3">
              <div className="min-w-0">
                <Link href={`/jobs/${job.id}`} className="font-semibold hover:underline touch:inline-flex touch:items-center" data-testid={`link-job-${job.id}`}>{job.name}</Link>
                <p className="text-sm text-muted-foreground">{[job.customerName, job.number, job.address].filter(Boolean).join(' · ')}</p>
              </div>
              <Button variant="outline" size="sm" onClick={() => navigate(`/jobs/${job.id}`)}>Open job</Button>
            </div>
            <div className="divide-y">{racks.map((r) => <RackRow key={r.id} rack={r} />)}</div>
          </Card>
        ))}
        {!!data?.unlinked.length && (
          <section>
            <h2 className="mb-1 mt-6 text-base font-semibold">Not linked to a job</h2>
            <p className="mb-3 text-sm text-muted-foreground">Racks made before jobs were in ProTech OS that could not be matched automatically.</p>
            <div className="space-y-3">
              {data.unlinked.map(({ project, racks }) => (
                <Card key={project.id} data-testid={`group-unlinked-${project.id}`}>
                  <div className="flex flex-wrap items-start justify-between gap-2 border-b px-4 py-3">
                    <div className="min-w-0">
                      <p className="font-semibold">{project.name}</p>
                      <p className="text-sm text-muted-foreground">{[project.clientName, project.dtoolsProjectNumber, project.jobAddress].filter(Boolean).join(' · ')}</p>
                    </div>
                    {canEdit && (
                      <Button variant="outline" size="sm" onClick={() => setPicking({ mode: 'link', projectId: project.id, name: project.name })} data-testid={`button-link-${project.id}`}>
                        <Link2 /> Link to job
                      </Button>
                    )}
                  </div>
                  <div className="divide-y">{racks.map((r) => <RackRow key={r.id} rack={r} />)}</div>
                </Card>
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
