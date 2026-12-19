import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronRight, ClipboardCheck } from 'lucide-react';
import { useMemo, useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import type { EngineeringSummary } from '@shared/engineering';
import { Badge, Banner, Button, Checkbox, EmptyState, ErrorState, Field, Input, Loading, PageHeader, Segmented, useToast } from '../../components/ui';
import { errorMessage } from '../../lib/api';
import { osFetch } from '../../lib/osApi';
import { indexWorkspace, useWs } from '../../lib/workspace';
import { when } from '../consultations/api';
import { reviewStatus } from './Evidence';

interface Settings {
  keyConfigured: boolean;
  enabled: boolean;
  monthlyLimit: number;
  used: number;
  notionConfigured: boolean;
  auto: boolean;
}
interface Reviews { reviews: EngineeringSummary[]; settings?: Settings }

function ResearchSettings({ settings }: { settings: Settings }) {
  const client = useQueryClient();
  const toast = useToast();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [open, setOpen] = useState(false);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    setPending(true);
    setError('');
    const data = new FormData(event.currentTarget);
    // Keep credentials out of React state, mutation caches and storage.
    const field = event.currentTarget.elements.namedItem('apiKey');
    if (field instanceof HTMLInputElement) field.value = '';
    try {
      const apiKey = String(data.get('apiKey') ?? '').trim();
      const updated = await osFetch<Settings>('/engineering/settings', {
        method: 'PUT',
        body: {
          ...(apiKey && { apiKey }),
          enabled: data.has('enabled'),
          auto: data.has('auto'),
          monthlyLimit: Number(data.get('monthlyLimit')),
        },
      });
      client.setQueryData<Reviews>(['engineering', 'reviews'], current => current && { ...current, settings: updated });
      void client.invalidateQueries({ queryKey: ['engineering', 'quote'] });
      toast.show({ kind: 'success', message: 'Research settings saved.' });
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setPending(false);
    }
  }
  return (
    <details className="card eng-source eng-settings" onToggle={e => setOpen(e.currentTarget.open)}>
      <summary>Research settings <span className="muted">· {!settings.enabled ? 'Off' : settings.used >= settings.monthlyLimit ? 'Limit reached' : 'On'} · {settings.used} of {settings.monthlyLimit} runs this month</span></summary>
      {open && <form className="stack" onSubmit={submit} autoComplete="off">
        <p className="small">Paid research uses a dedicated OpenAI key. Local checks stay available when online research is off.</p>
        <div className="row">
          <Badge tone={settings.keyConfigured ? 'success' : 'neutral'}>OpenAI {settings.keyConfigured ? 'configured' : 'not set up'}</Badge>
          <Badge tone={settings.notionConfigured ? 'success' : 'neutral'}>Notion {settings.notionConfigured ? 'configured' : 'not set up'}</Badge>
        </div>
        {error && <Banner kind="danger">{error}</Banner>}
        <Field label="Engineering API key" hint={settings.keyConfigured ? 'Leave blank to keep the current key.' : 'Add a dedicated key before enabling research.'}>
          {props => <Input {...props} type="password" name="apiKey" autoComplete="new-password" autoCapitalize="off" maxLength={512} spellCheck={false} disabled={pending} />}
        </Field>
        <Field label="Monthly research limit" hint="1–500 runs across all staff. Turn off online research to set the limit to zero.">
          {props => <Input {...props} type="number" required name="monthlyLimit" defaultValue={settings.monthlyLimit} min={0} max={500} step={1} disabled={pending} />}
        </Field>
        <Checkbox name="enabled" label="Enable online research" defaultChecked={settings.enabled} disabled={pending} />
        <Checkbox name="auto" label="Automatically research changes to saved reviews" defaultChecked={settings.auto} disabled={pending} />
        <div><Button type="submit" pending={pending}>Save settings</Button></div>
      </form>}
    </details>
  );
}

function open(r: EngineeringSummary) {
  return r.unresolved > 0 || r.status === 'failed' || r.status === 'researching' || r.status === 'queued';
}

function Result({ review: r }: { review: EngineeringSummary }) {
  if (r.critical > 0) return <Badge tone="danger">{r.critical} critical</Badge>;
  if (r.status === 'failed') return <Badge tone="danger">Retry research</Badge>;
  if (r.status === 'queued' || r.status === 'researching') return <Badge tone="info">{reviewStatus[r.status]}</Badge>;
  if (r.unresolved) return <Badge tone="signal">{r.unresolved} open</Badge>;
  return <Badge>No open findings</Badge>;
}

export default function Engineering() {
  const [filter, setFilter] = useState<'open' | 'all'>('open');
  const [search, setSearch] = useState('');
  const ws = useWs();
  const index = useMemo(() => indexWorkspace(ws), [ws]);
  const q = useQuery({
    queryKey: ['engineering', 'reviews'],
    queryFn: () => osFetch<Reviews>('/engineering/reviews'),
    retry: false,
    gcTime: 0,
    refetchInterval: query => query.state.data?.reviews.some(r => r.status === 'queued' || r.status === 'researching') ? 8000 : false,
  });
  if (q.isPending) return <Loading label="Opening engineering reviews…" />;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  const reviews = q.data.reviews.map(r => {
    const quote = index.quotes.get(r.quoteId);
    const client = quote && index.clientOfOpportunity(quote.opportunityId);
    const label = [quote && `${quote.number} · v${quote.version}`, client?.name].filter(Boolean).join(' · ');
    return { review: r, label };
  });
  const matches = reviews.filter(({ review, label }) => (filter === 'all' || open(review)) &&
    `${review.title} ${label}`.toLowerCase().includes(search.trim().toLowerCase()));
  matches.sort((a, b) => b.review.critical - a.review.critical || b.review.unresolved - a.review.unresolved);
  return (
    <div className="stack-l" data-testid="engineering-reviews">
      <PageHeader title="Engineering" sub="Saved design reviews across proposals."
        actions={<Link to="/quotes" className="btn btn-primary">Browse proposals</Link>} />
      {q.data.settings && <ResearchSettings settings={q.data.settings} />}
      {reviews.length > 0 && <div className="row eng-between">
        <Segmented<'open' | 'all'> label="Review status" value={filter} onChange={setFilter}
          options={[{ id: 'open', label: 'Open', count: reviews.filter(({ review }) => open(review)).length }, { id: 'all', label: 'All', count: reviews.length }]} />
        <Input aria-label="Search engineering reviews" className="eng-search" placeholder="Search client or proposal" value={search} onChange={e => setSearch(e.target.value)} />
      </div>}
      {matches.length ? <ul className="card eng-list">
        {matches.map(({ review, label }) => (
          <li key={review.quoteId}>
            <Link to={`/quotes/${encodeURIComponent(review.quoteId)}?tab=engineering`} className="eng-link">
              <div className="grow">
                <div className="small muted">{label}</div>
                <strong>{review.title}</strong>
                <div className="small muted">{[reviewStatus[review.status], when(review.reviewedAt)].filter(Boolean).join(' · ')}</div>
              </div>
              <Result review={review} />
              <ChevronRight aria-hidden size={18} />
            </Link>
          </li>
        ))}
      </ul> : <EmptyState icon={<ClipboardCheck aria-hidden />}
          title={!reviews.length ? 'No design reviews yet' : search ? 'No matching proposals' : 'No open reviews'}>
          {!reviews.length ? 'Open a saved proposal and choose Engineering to check the design.'
            : search ? 'Try a different client or proposal.' : 'Select All to see previous checks.'}
        </EmptyState>}
    </div>
  );
}
