import { DisclosureSummary } from '@/components/ui/disclosure';
import { DirectoryTools } from '../../components/DirectoryTools';
import { Link as OsLink } from 'wouter';
import { queryClient } from '@/lib/queryClient';
import type { AuthState } from '@/lib/types';
import { Button as OsButton } from '@/components/ui/button';
import { NetworkPlanner } from '@/components/network/NetworkPlanner';
import { BenchTests } from './BenchTests';
import { InquiryQueue } from './Inquiries';
import { Observations } from './Observations';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronRight, ClipboardCheck } from 'lucide-react';
import { useMemo, useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import type { EngineeringSummary, EngineeringSample, EngineeringUsage, EngineeringAllowance } from '@shared/engineering';
import { ButtonLink, Badge, Banner, Button, Checkbox, EmptyState, ErrorState, Field, Input, Loading, PageHeader, Segmented, useToast } from '../../components/ui';
import { errorMessage } from '../../lib/api';
import { osFetch } from '../../lib/osApi';
import { indexWorkspace, useWs } from '../../lib/workspace';
import { when } from '../consultations/api';
import { reviewStatus } from './Evidence';
import { ResearchUsage } from './ResearchUsage';

interface Settings {
  keyConfigured: boolean;
  enabled: boolean;
  monthlyLimit: number;
  used: number;
  keySource: 'dedicated' | 'sales' | 'none';
  notionSource: 'dedicated' | 'proposals' | 'unavailable' | 'none';
  auto: boolean;
}
interface ConnectionCheck {
  openai: 'available' | 'missing' | 'restricted' | 'unconfirmed';
  preferences: boolean;
  technical: boolean;
  notionWarning: boolean;
}
interface Reviews {
  reviews: EngineeringSummary[];
  settings?: Settings;
  sample?: EngineeringSample | null;
  usage?: EngineeringUsage;
  allowance?: EngineeringAllowance;
}

function ResearchSettings({ settings, sample }: { settings: Settings; sample?: EngineeringSample | null }) {
  const client = useQueryClient();
  const toast = useToast();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [open, setOpen] = useState(false);
  const [override, setOverride] = useState(false);
  const [testing, setTesting] = useState(false);
  const [confirm, setConfirm] = useState(false);
  async function runSample() {
    if (testing || (sample && !sample.retryOf) || !confirm) return;
    setTesting(true);
    setError('');
    try {
      const result = await osFetch<EngineeringSample>('/engineering/connections/sample', { body: {confirm: 'paid-web-test', retryOf: sample?.retryOf} });
      client.setQueryData<Reviews>(['engineering', 'reviews'], current => current && { ...current, sample: result });
      if (client.getQueryData<Reviews>(['engineering', 'reviews'])?.usage) {
        void client.invalidateQueries({queryKey: ['engineering','reviews']});
      }
    } catch (err) {
      setError(errorMessage(err));
      void client.invalidateQueries({queryKey:['engineering','reviews']});
    } finally {
      setConfirm(false);
      setTesting(false);
    }
  }
  const [checking, setChecking] = useState(false);
  const [check, setCheck] = useState<ConnectionCheck>();
  const shared = settings.keySource === 'sales';
  const notion = settings.notionSource;
  async function checkSaved() {
    setChecking(true);
    setCheck(undefined);
    setError('');
    try {
      setCheck(await osFetch<ConnectionCheck>('/engineering/connections/check', { method: 'POST', body: {} }));
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setChecking(false);
    }
  }
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending || checking || testing) return;
    setCheck(undefined);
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
      void client.invalidateQueries({ queryKey: ['engineering'] });
      toast.show({ kind: 'success', message: 'Research settings saved.' });
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setPending(false);
    }
  }
  return (
    <details className="card eng-source eng-settings" onToggle={e => { setOpen(e.currentTarget.open); if (!e.currentTarget.open) { setOverride(false); setConfirm(false); setCheck(undefined); } }}>
      <DisclosureSummary density="row">Research settings <span className="muted">· {!settings.enabled ? 'Off' : !settings.keyConfigured ? 'Key unavailable' : settings.used >= settings.monthlyLimit ? 'Limit reached' : 'On'} · {settings.used} of {settings.monthlyLimit} runs this month</span></DisclosureSummary>
      {open && <form className="stack" onSubmit={submit} autoComplete="off">
        <div className="row">
          <Badge tone={settings.keyConfigured ? 'success' : 'neutral'}>
            {shared ? 'OpenAI · Sales drafts' : settings.keyConfigured ? 'OpenAI · Engineering' : 'OpenAI unavailable'}
          </Badge>
          <Badge tone={notion === 'proposals' || notion === 'dedicated' ? 'success' : 'neutral'}>
            {notion === 'proposals' ? 'Notion · Product preferences' : notion === 'dedicated' ? 'Notion · Engineering' : 'Notion unavailable'}
          </Badge>
        </div>
        <p className="small">{shared ? 'Engineering shares the Sales OpenAI account and billing. Its review limit is separate.' :
          'Use the tested Sales connection or supply a separate Engineering key.'}
          {' '}Local checks work with paid research off.</p>
        <div className="row">
          <Button type="button" size="s" pending={checking} disabled={pending} onClick={checkSaved}>Check connections</Button>
          <span className="small muted">Checks saved access without running a review.</span>
        </div>
        {check && <div role="status" className="small">
          <p>{check.openai === 'available' ? 'OpenAI confirmed access to GPT-6.3 Astra.' :
            check.openai === 'restricted' ? 'OpenAI restricts model lookup for this key. The web test checks research separately.' :
            check.openai === 'missing' ? 'No usable OpenAI key. Check Sales drafts in Integrations.' : 'Could not verify Astra access. Check the saved OpenAI connection.'}</p>
          <p>{check.preferences && check.technical ? 'Notion returned approved product preferences and engineering rules.' :
            check.preferences ? 'Notion returned product preferences only.' : check.technical ? 'Notion returned engineering rules only.' :
              'No approved Notion content was available.'}
            {check.notionWarning && ' Check the page permissions and approved sections.'}</p>
        </div>}
        {(settings.keyConfigured || sample) && <div className="stack small">
          <strong>Web test · Episode Lynk</strong>
          {sample && <div role="status" style={{overflowWrap:'anywhere'}}>
            <p>{sample.status === 'started' ? 'Test started. Refresh for the result. The request will not be repeated.' :
              sample.status === 'cited' ? 'Web search returned cited findings. Confirm the passages before relying on them.' :
                sample.status === 'uncited' ? 'Search completed without usable exact-model evidence.' : 'Research test failed.'}</p>
            <p>{when(sample.startedAt)} · {sample.searches} {sample.searches === 1 ? 'search' : 'searches'} · {sample.sources} {sample.sources === 1 ? 'source' : 'sources'} · {sample.citations.length} {sample.citations.length === 1 ? 'cited finding' : 'cited findings'}</p>
            {sample.diagnostic && <p>{sample.diagnostic} {sample.http && 'HTTP ' + sample.http}</p>}
            {sample.status !== 'started' && <details>
              <DisclosureSummary density="row">Test details</DisclosureSummary>
              <p>{sample.inputCount} input tokens · {sample.outputCount} output tokens</p>
              {sample.citations.map((item, index) => <div key={index}>
                <p>{item.detail}</p>
                <p>“{item.excerpt}”</p>
                <p>{item.nextStep}</p>
                <a href={item.url} target="_blank" rel="noopener noreferrer">Source {index + 1} · {new URL(item.url).hostname}</a>
              </div>)}
            </details>}
              {!!sample.primarySources?.length && <details>
                <DisclosureSummary density="row">Manufacturer links from search</DisclosureSummary>
                <p>These links are leads. Check the model and passage before relying on them.</p>
                {sample.primarySources.map(url => <p key={url}><a href={url} target="_blank" rel="noopener noreferrer">{url}</a></p>)}
              </details>}
          </div>}
          {settings.keyConfigured && (!sample || sample.retryOf) && <>
            <p>Can the EA-300-LYNK play the same Control4 audio wirelessly in another room?</p>
            {confirm && <p>Uses the saved OpenAI key for one paid request with up to four web searches. No client data is sent. This separate test leaves monthly reviews and automation unchanged.</p>}
            <div className="row">
              {confirm ? <>
                <Button type="button" size="s" pending={testing} onClick={runSample}>Run one paid test</Button>
                <Button type="button" size="s" disabled={testing} onClick={() => setConfirm(false)}>Cancel</Button>
              </> : <Button type="button" size="s" disabled={pending || checking || testing} onClick={() => setConfirm(true)}>{sample ? 'Review paid retest' : 'Review paid test'}</Button>}
            </div>
          </>}
        </div>}
        {error && <Banner kind="danger">{error}</Banner>}
        {shared && <div><Button type="button" size="s" aria-expanded={override} onClick={() => setOverride(!override)}>
          {override ? 'Keep the Sales key' : 'Use a separate Engineering key'}
        </Button></div>}
        {(!shared || override) && <Field label="Engineering API key" hint={shared ? 'Saving a key here overrides Sales for Engineering only.' :
          settings.keyConfigured ? 'Leave blank to keep the current key.' : 'You can also test your Sales key in Integrations.'}>
          {props => <Input {...props} type="password" name="apiKey" autoComplete="new-password" autoCapitalize="off" maxLength={512} spellCheck={false} disabled={pending} />}
        </Field>}
        <Field label="Monthly research limit" hint="Paid attempts count across all staff each UTC month. Extra runs need your approval. Charges vary by usage.">
          {props => <Input {...props} type="number" required name="monthlyLimit" defaultValue={settings.monthlyLimit} min={0} max={500} step={1} disabled={pending} />}
        </Field>
        <Checkbox name="enabled" label="Enable online research" defaultChecked={settings.enabled} disabled={pending} />
        <Checkbox name="auto" label="Automatically research changes to saved reviews" defaultChecked={settings.auto} disabled={pending} />
        <p className="small muted">Start a review with Check design. Automatic research groups related edits and reuses recent evidence when possible.</p>
        <div><Button type="submit" disabled={checking || testing} pending={pending}>Save settings</Button></div>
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
  const { data: session } = useQuery<AuthState>({ queryKey: ['/api/auth/state'], staleTime: 60_000 }, queryClient);
  const [filter, setFilter] = useState<'open' | 'all'>('open');
  const [search, setSearch] = useState('');
  const ws = useWs();
  const index = useMemo(() => indexWorkspace(ws), [ws]);
  const q = useQuery({
    queryKey: ['engineering', 'reviews'],
    queryFn: () => osFetch<Reviews>('/engineering/reviews'),
    retry: false,
    gcTime: 0,
    refetchInterval: query => {
      const data = query.state.data;
      if (!data || query.state.error) return false;
      if (data.reviews.some(r => r.status === 'queued' || r.status === 'researching')) return 8000;
      return data.allowance?.owner && data.settings?.enabled ? 30000 : false;
    },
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
    <div className="stack-l eng-directory" data-testid="engineering-reviews">
      <PageHeader title="Engineering" sub="Saved design reviews across proposals."
        actions={<>
          <NetworkPlanner />
          {(session?.user?.access.projects ?? 'none') !== 'none' && <OsButton asChild inset="compact" variant="outline" data-testid="engineering-conduit">
            <OsLink href="/conduit" aria-label="Conduit Calculator">Conduit<span className="hidden sm:inline">Calculator</span></OsLink>
          </OsButton>}
          <ButtonLink variant="primary"><Link to="/quotes" aria-label="Browse proposals"><span className="hidden sm:inline">Browse proposals</span><span className="hidden min-[350px]:inline sm:hidden">Proposals</span><span className="min-[350px]:hidden">Quotes</span></Link></ButtonLink>
        </>} />
      {q.data.settings && q.data.usage && <ResearchUsage settings={q.data.settings} usage={q.data.usage} allowance={q.data.allowance} />}
      {q.data.settings && (q.data.allowance?.owner === false
        ? <p className="small muted">The administrator who set up research manages the allowance and approves extra reviews.</p>
        : <ResearchSettings settings={q.data.settings} sample={q.data.sample} />)}
      <BenchTests />
      <InquiryQueue />
      {q.data.settings && q.data.allowance?.owner && <Observations />}
      {reviews.length > 0 && <div className="row eng-between">
        <Segmented<'open' | 'all'> label="Review status" value={filter} onChange={setFilter}
          options={[{ id: 'open', label: 'Open', count: reviews.filter(({ review }) => open(review)).length }, { id: 'all', label: 'All', count: reviews.length }]} />
        <DirectoryTools label="Search engineering reviews" value={search} setValue={setSearch} />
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
