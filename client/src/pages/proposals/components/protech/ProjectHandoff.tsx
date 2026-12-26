// Both proposal views use the same signed job and current equipment comparison.
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ExternalLink } from 'lucide-react';
import { useState } from 'react';
import { formatCents } from '@shared/proposals/money';
import { ButtonLink, Banner, Button } from '../ui';
import { Table } from '@/components/ui/table';
import { ApiError, errorMessage } from '../../lib/api';
import { osFetch, type HandoffView } from '../../lib/osApi';
import './protech-os.css';

interface Result {
  handoff: HandoffView | null;
  canOpenJob: boolean;
  canCreateJob: boolean;
}

export function useProjectHandoff(projectId?: string) {
  return useQuery({
    queryKey: ['os-handoff', projectId], enabled: !!projectId, retry: false,
    refetchOnWindowFocus: 'always', refetchOnMount: 'always',
    queryFn: () => osFetch<Result>(`/projects/${encodeURIComponent(projectId!)}/handoff`),
  });
}

type Query = ReturnType<typeof useProjectHandoff>;

// Don't show an earlier customer's link if verification failed or is still pending.
export function currentHandoff(q: Query) {
  return q.isSuccess && !q.isFetching ? q.data?.handoff : undefined;
}

function Comparison({ handoff: h }: { handoff: HandoffView }) {
  const review = h.equipmentReview;
  const status = review?.status;
  const differences = review?.findings?.flatMap(f => {
    if (f.reason === 'quantity') return [`${f.room} · ${f.sku} · ${f.expected} approved, ${f.received} listed`];
    if (f.reason === 'split_or_combined') return [`${f.room} · ${f.sku} · Same quantity across a different number of lines`];
    return [];
  }) ?? [];
  return (
    <div className="stack" data-testid="text-handoff">
      <p className="small">
        The original handoff included {h.equipmentLines} equipment line{h.equipmentLines === 1 ? '' : 's'}.
        {h.method === 'e_signature' && h.signerName && <> Signed by {h.signerName}.</>}
      </p>
      {status === 'match' ? (
        <p className="small">The list matches the accepted scope. Purchasing checks stock, deposit clearance and approvals before ordering.</p>
      ) : status ? (
        <Banner kind="warn" title="Review the equipment list">
          {status === 'review' ? 'The current list differs from the accepted scope. Check rooms, items and quantities against approved changes before ordering.'
            : status === 'incomplete' ? 'Some details are missing or unclear. Confirm the room, item and quantity for each line before ordering.'
            : 'The linked list could not be compared. Confirm the job and list before ordering.'}
          {!!differences.length && (
            <ul className="mt-2 space-y-1 break-words" aria-label="Equipment differences">
              {differences.slice(0, 3).map(line => <li key={line}>{line}</li>)}
              {(review?.findingCount ?? 0) > 3 && <li>Check the remaining differences in Kickoff.</li>}
            </ul>
          )}
        </Banner>
      ) : (
        <p className="small muted">Equipment comparison is unavailable in this view.</p>
      )}
    </div>
  );
}

export function ProjectHandoff({ projectId }: { projectId: string }) {
  const query = useProjectHandoff(projectId);
  return <HandoffPanel key={projectId} projectId={projectId} query={query} />;
}

export function HandoffPanel({ projectId, query: q, onQuote = false }: { projectId: string; query: Query; onQuote?: boolean }) {
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const h = currentHandoff(q);
  const heading = onQuote ? 'os-handoff-h' : 'handoff-h';
  const make = async () => {
    if (h !== null || !q.data?.canCreateJob || busy) return;
    setBusy(true);
    setError(null);
    try {
      await osFetch(`/projects/${encodeURIComponent(projectId)}/handoff`, { body: {} });
    } catch (e) {
      setError(e);
    } finally {
      // A lost reply can still mean that the job was created.
      await qc.invalidateQueries({ queryKey: ['os-handoff', projectId] });
      setBusy(false);
    }
  };
  return (
    <section className="card card-pad stack" aria-labelledby={heading} data-testid="card-project-handoff">
      <div className="row-between">
        <h2 className="qe-h2" id={heading}>{onQuote ? 'After acceptance' : 'Job and milestones'}</h2>
        {h && <span className="os-badge">Created in ProTech OS</span>}
      </div>
      {q.isPending || q.isFetching ? <p className="small muted" role="status">Checking the job…</p> : h === undefined ? (
        <div className="stack" role="alert" data-testid="handoff-unavailable">
          <Banner kind="warn" title="Job details unavailable">
            {q.error instanceof ApiError && q.error.code === 'billing_customer_review'
              ? 'Review the signed customer and linked job before continuing.'
              : 'Check the existing job before creating another one or ordering equipment.'}
          </Banner>
          <div><Button size="s" onClick={() => void q.refetch()}>Check again</Button></div>
        </div>
      ) : h ? (
        <>
          <Comparison handoff={h} />
          <div className="row">
            {!onQuote && q.data?.canOpenJob && <ButtonLink size="s"><a href={`/projects/${h.coreProjectId}`} data-testid="link-project-job"><ExternalLink aria-hidden /> Open the job</a></ButtonLink>}
            <Button size="s" onClick={() => void q.refetch()}>Refresh list</Button>
          </div>
          <Table layout="embedded" density="compact" data-testid="table-milestones">
            <tbody>
              {h.milestones.map((m) => (
                <tr key={m.key} className="border-t border-line">
                  <td className="py-1.5 align-top"><strong>{m.label}</strong> <span className="muted">{m.percent}%</span><div className="xs muted">{m.due}</div></td>
                  <td className="whitespace-nowrap py-1.5 text-right align-top tabular-nums">{formatCents(m.amountCents)}</td>
                </tr>
              ))}
            </tbody>
          </Table>
        </>
      ) : (
        <div className="stack">
          {!!error && <Banner kind="danger">{errorMessage(error)}</Banner>}
          <p className="small muted">This project has no job handoff yet.</p>
          {q.data?.canCreateJob && <div><Button pending={busy} onClick={() => void make()} data-testid="button-create-job">Create the job and equipment list</Button></div>}
        </div>
      )}
    </section>
  );
}
