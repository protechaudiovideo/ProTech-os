// Link review (SPN-004): module records the job spine could not attach to a job by itself (no D-Tools id or
// number, and no exact customer + name match, or several matches). Pick the job, or dismiss a record that is
// not for a job. Customers "manage".
import { LoadError } from '@/components/load-error';
import { Link } from 'wouter';
import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { RefreshCw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from './light-card';
import { useToast } from '@/hooks/use-toast';
import { ApiError, post } from '@/lib/api';
import { JobPicker, jobLabel } from '@/components/job-link';
import { JOB_LINK_LABELS, type JobLinkModule } from '@shared/job-links';
import { PageHeader } from '../main';
import { CrmNav } from './common';

interface Item {
  id: string; version: string; module: JobLinkModule; sourceRef: string; label: string; reason: string; status: string; createdAt: string;
  details: { candidateIds?: string[]; client?: string | null } | null;
}
interface Response { canRun: boolean; items: Item[]; jobs: Array<{ id: string; name: string; number: string | null; customerName: string | null }>; counts: { pending: number; resolved: number; dismissed: number } }

const REASONS: Record<string, string> = {
  no_match: 'No matching job', several_matches: 'More than one possible job', manual: 'Set by hand',
  verify_site: 'Check the installation site', dtools_id: 'Different D-Tools records', dtools_number: 'Project numbers differ',
  customer: 'Check the customer', site: 'Check the installation site', handoff: 'Check the signed job',
  inactive: 'Check the job and list status',
};

export function JobLinksPage() {
  const { data, isLoading, error, refetch } = useQuery<Response>({ queryKey: ['/api/jobs/link-review/items'] });
  const qc = useQueryClient();
  const { toast } = useToast();
  const [picking, setPicking] = useState<Item | null>(null);
  const currentId = new URLSearchParams(window.location.search).get('job');
  const current = data?.jobs.find(j => j.id === currentId);
  const [running, setRunning] = useState(false);
  const refresh = () => qc.invalidateQueries({ predicate: q => {
    const key = String(q.queryKey[0]);
    return key === 'job-link' || key.startsWith('/api/jobs/') || key.startsWith('/api/lifecycle/jobs/');
  } });
  const fail = (err: unknown) => toast({ title: 'Not saved', description: err instanceof ApiError ? err.message : 'Something went wrong.', variant: 'destructive' });
  async function act(fn: () => Promise<unknown>, title: string) {
    try {
      await fn();
      toast({ title });
      setPicking(null);
      await refresh();
    } catch (err) {
      fail(err);
      if (err instanceof ApiError && [404, 409].includes(err.status)) {
        setPicking(null);
        await refresh();
      }
    }
  }
  return (
    <><CrmNav top /><div className="mx-auto max-w-6xl">
      <PageHeader
        title="Job links"
        description="Materials lists, Timeclock projects, proposals and calculator designs that could not be matched to a job automatically."

      />

      {error ? <LoadError label="job links" error={error} retry={() => void refetch()} /> : isLoading || !data ? <p className="text-sm text-muted-foreground">Loading…</p> : (
        <div className="space-y-2">
          {current && <Link className="block py-2 text-sm text-brand" href={`/projects/${encodeURIComponent(current.id)}?tab=equipment`}>Back to {jobLabel(current)} · Equipment</Link>}
          <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-sm text-muted-foreground" data-testid="text-link-review-count">{data.counts.pending} to review · {data.counts.resolved} linked · {data.counts.dismissed} dismissed</p>

          <Button variant="outline" size="action" className="!min-h-11" disabled={running || !data.canRun} data-testid="button-run-auto-link" onClick={async () => {
            setRunning(true);
            await act(() => post('/api/jobs/link-review/run'), 'Matched what could be matched');
            setRunning(false);
          }}><RefreshCw /> Match again</Button>
          </div>
          <p className="text-xs text-muted-foreground">{data.canRun ? 'Match again checks records across all jobs. ' : 'You need access to the source records to run matching. '}Check the project number and client before linking a list.</p>
          {data.items.length === 0 && <Card><CardContent className="py-8 text-center text-sm text-muted-foreground">No pending link reviews. If a job has no materials list, check Readiness before creating another.</CardContent></Card>}
          {data.items.map((it) => {
            const candidates = (it.details?.candidateIds ?? []).map((id) => data.jobs.find((j) => j.id === id)).filter(Boolean) as Response['jobs'];
            return (
              <Card key={it.id} data-testid={`card-link-review-${it.id}`}>
                <CardContent className="flex flex-wrap items-center justify-between gap-3 py-3">
                  <div className="min-w-0 max-w-full [overflow-wrap:anywhere]">
                    <div className="font-medium">{it.label}</div>
                    <div className="text-xs text-muted-foreground">{JOB_LINK_LABELS[it.module]?.module ?? it.module} · {REASONS[it.reason] ?? it.reason}</div>
                    {candidates.length > 0 && (
                      <div className="mt-2 flex flex-wrap gap-2">
                        {candidates.map((j) => (
                          <Button key={j.id} size="action" className="!min-h-11 max-w-full text-left" variant="outline" onClick={() => act(() => post(`/api/jobs/link-review/${it.id}/resolve`, { coreProjectId: j.id, expectedVersion: it.version }), 'Linked')} data-testid={`button-link-candidate-${j.id}`}>
                            {j.number ? `${j.number} · ` : ''}{jobLabel(j)}
                          </Button>
                        ))}
                      </div>
                    )}
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <Button size="action" className="!min-h-11" onClick={() => setPicking(it)} data-testid={`button-pick-job-${it.id}`}>Pick job</Button>
                    <Button size="action" className="!min-h-11" variant="ghost" onClick={() => act(() => post(`/api/jobs/link-review/${it.id}/dismiss`, { expectedVersion: it.version }), 'Dismissed')} data-testid={`button-dismiss-link-${it.id}`}>Not for a job</Button>
                  </div>
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}
      {picking && (
        <JobPicker
          current={null}
          onClose={() => setPicking(null)}
          onPick={async (coreProjectId) => {
            if (!coreProjectId) return;
            await act(() => post(`/api/jobs/link-review/${picking.id}/resolve`, {
              coreProjectId, expectedVersion: picking.version,
            }), 'Linked');
          }}
        />
      )}
    </div></>
  );
}
