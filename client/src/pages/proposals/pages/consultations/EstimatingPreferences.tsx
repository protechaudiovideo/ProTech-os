import { DisclosureSummary } from '@/components/ui/disclosure';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router';
import { Banner, Button } from '../../components/ui';
import { errorMessage } from '../../lib/api';
import { osFetch } from '../../lib/osApi';
import { useProposalAccess } from './api';

type Decision = 'approved' | 'rejected';
type Pattern = {
  key: string;
  revision: string;
  summary: string;
  count: number;
  status: Decision | 'pending';
  examples: Array<{ quoteId: string; number: string; detail: string }>;
};

const key = ['estimate-feedback'] as const;
export function EstimatingPreferences() {
  const manager = useProposalAccess() === 'manage';
  const client = useQueryClient();
  const query = useQuery({
    queryKey: key,
    queryFn: () => osFetch<{ tracked: number; patterns: Pattern[] }>('/feedback'),
    enabled: manager,
  });
  const decision = useMutation({
    mutationFn: (body: { key: string; revision: string; decision: Decision }) =>
      osFetch('/feedback/decision', { body }),
    retry: false,
    onSettled: () => client.invalidateQueries({ queryKey: key }),
  });
  if (!manager) return null;
  if (query.isError) return (
    <Banner kind="warn" title="Couldn’t load estimating preferences"
      action={<Button size="s" onClick={() => void query.refetch()}>Retry</Button>}>
      {errorMessage(query.error)}
    </Banner>
  );
  if (!query.data) return null;
  const { tracked, patterns } = query.data;
  const pending = patterns.filter(p => p.status === 'pending').length;
  return (
    <details className="card card-pad cns-preferences">
      <DisclosureSummary density="inline"><strong>Estimating preferences</strong> · {pending ? pending + ' to review' : 'Up to date'}</DisclosureSummary>
      <div className="stack small">
        <p className="muted">Tracking {tracked} {tracked === 1 ? 'draft' : 'drafts'}. Edits across at least two clients can become suggestions.
          Approved preferences guide future estimates. Existing proposals stay unchanged.</p>
        {decision.isError && <Banner kind="warn" title="Check the latest decision">{errorMessage(decision.error)}</Banner>}
        {!patterns.length && <p>No repeated changes to review yet.</p>}
        {patterns.map(p => (
          <div key={p.key} className="stack">
            <div><strong>{p.summary}</strong>
              <p className="muted">{p.count} {p.count === 1 ? 'client' : 'clients'} · {p.status === 'pending' ? 'Needs review' : p.status === 'approved' ? (p.count >= 2 ? 'Approved' : 'Paused · fewer than two clients') : 'Dismissed'}</p>
            </div>
            {p.examples.map(ex => (
              <div key={ex.quoteId}><Link to={'/quotes/' + encodeURIComponent(ex.quoteId)}>{ex.number}</Link> · {ex.detail}</div>
            ))}
            <div className="row">
              {p.status !== 'approved' && p.count >= 2 && <Button size="s" variant="primary" disabled={decision.isPending}
                onClick={() => decision.mutate({ key: p.key, revision: p.revision, decision: 'approved' })}>
                Approve for future estimates
              </Button>}
              {p.status !== 'rejected' && <Button size="s" variant="ghost" disabled={decision.isPending}
                onClick={() => decision.mutate({ key: p.key, revision: p.revision, decision: 'rejected' })}>
                {p.status === 'approved' ? 'Stop using' : 'Dismiss'}
              </Button>}
            </div>
          </div>
        ))}
      </div>
    </details>
  );
}
