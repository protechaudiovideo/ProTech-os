import { FileText, Plus, Search, UserRound } from 'lucide-react';
import { CustomerProposalDialog } from '../../components/protech/CustomerProposalDialog';
import '../../components/protech/protech-os.css';
import { useMemo, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import type { QuoteStatus } from '@shared/proposals/constants';
import { formatDateOnly } from '@shared/proposals/dates';
import { formatCents } from '@shared/proposals/money';
import { QuoteStatusBadge } from '../../components/StatusBadges';
import { Banner, Button, Dialog, Field, Input, IssueList, Money, PageHeader, Select } from '../../components/ui';
import { EmptyState as DsEmptyState, ListGroup, Segmented as DsSegmented, useFab, useIsPhone } from '@/components/ds';
import { QuoteRow } from '../../components/QuoteRow';
import { errorMessage } from '../../lib/api';
import { isAcceptedInMonth, isQuoteExpired, latestVersions, presentedAwaiting, quoteTotal, versionKey } from '../../lib/metrics';
import { indexWorkspace, useCommand, useWs } from '../../lib/workspace';

// D-45 redesign: the main views are a Segmented control (All, Active, Accepted, Declined); the three headline numbers
// under the title are filters too (Waiting on client, Accepted this month, Drafts). Phones list proposals as
// design-system rows; desktop keeps the table.
type View = 'all' | 'active' | 'accepted' | 'declined';
type Focus = 'waiting' | 'acceptedMonth' | 'drafts' | null;
type Sort = 'newest' | 'value' | 'expiry';

const VIEW_LABELS: Record<View, string> = { all: 'All', active: 'Active', accepted: 'Accepted', declined: 'Declined' };
const inView = (status: QuoteStatus, v: View) => v === 'all' || (v === 'active' ? status === 'open' || status === 'presented' : status === v);

/** The view and filter an address asks for (?status=, ?waiting=1 from the Overview and other pages). */
function fromParams(params: URLSearchParams): { view: View; focus: Focus } {
  const status = params.get('status');
  if (params.get('waiting') === '1' || status === 'presented') return { view: 'all', focus: 'waiting' };
  if (params.get('drafts') === '1' || status === 'open') return { view: 'all', focus: 'drafts' };
  if (params.get('month') === '1') return { view: 'all', focus: 'acceptedMonth' };
  if (status === 'accepted' || status === 'declined') return { view: status, focus: null };
  return { view: 'all', focus: null };
}

export default function QuotesDirectory() {
  const ws = useWs();
  const idx = indexWorkspace(ws);
  const phone = useIsPhone();
  const [params, setParams] = useSearchParams();
  const [view, setViewState] = useState<View>(() => fromParams(params).view);
  const [focus, setFocusState] = useState<Focus>(() => fromParams(params).focus);
  const [sort, setSort] = useState<Sort>('newest');
  const [q, setQ] = useState('');
  // Like D-Tools: one row per proposal (its latest version) unless older versions are asked for.
  const [allVersions, setAllVersions] = useState(false);
  const creating = params.get('new') === '1';
  const [forCustomer, setForCustomer] = useState(params.get('customer') === '1');
  const setCreating = (open: boolean) => {
    if (open) params.set('new', '1');
    else params.delete('new');
    setParams(params, { replace: true });
  };
  const clearFilterParams = () => {
    let changed = false;
    for (const k of ['status', 'waiting', 'drafts', 'month']) {
      if (params.has(k)) {
        params.delete(k);
        changed = true;
      }
    }
    if (changed) setParams(params, { replace: true });
  };
  const setView = (v: View) => {
    setViewState(v);
    setFocusState(null);
    clearFilterParams();
  };
  const toggleFocus = (f: Exclude<Focus, null>) => {
    setFocusState((cur) => (cur === f ? null : f));
    clearFilterParams();
  };
  useFab({ label: 'New proposal', icon: Plus, onClick: () => setCreating(true), testId: 'button-fab-new-proposal' });

  const rows = useMemo(
    () =>
      ws.quotes.map((quote) => {
        const client = idx.clientOfOpportunity(quote.opportunityId);
        return { quote, client, total: quoteTotal(quote), expired: isQuoteExpired(quote, ws.today), project: idx.projectByQuote.get(quote.id) ?? null };
      }),
    [ws, idx],
  );
  const latest = useMemo(() => latestVersions(ws.quotes), [ws]);
  const waiting = useMemo(() => new Set(presentedAwaiting(ws).list.map((x) => x.id)), [ws]);
  const acceptedThisMonth = (r: (typeof rows)[number]) => isAcceptedInMonth(r.quote, ws.today);
  const versionRows = rows.filter((r) => allVersions || r.quote.version === latest.get(versionKey(r.quote)));
  const focusRows = (f: Exclude<Focus, null>) =>
    f === 'waiting' ? rows.filter((r) => waiting.has(r.quote.id)) : f === 'drafts' ? versionRows.filter((r) => r.quote.status === 'open') : versionRows.filter(acceptedThisMonth);
  const shownRows = focus ? focusRows(focus) : versionRows.filter((r) => inView(r.quote.status, view));
  const needle = q.trim().toLowerCase();
  const list = shownRows
    .filter((r) => !needle || [r.quote.title, r.quote.number, r.client?.name ?? ''].some((f) => f.toLowerCase().includes(needle)))
    .sort((a, b) => {
      if (sort === 'value') return b.total - a.total;
      if (sort === 'expiry') return (a.quote.expiresOn || '9999').localeCompare(b.quote.expiresOn || '9999');
      return b.quote.createdAt.localeCompare(a.quote.createdAt);
    });
  const count = (v: View) => versionRows.filter((r) => inView(r.quote.status, v)).length;
  const shownValue = list.reduce((a, r) => a + r.total, 0);
  const focusLabel = focus === 'waiting' ? 'Waiting on client' : focus === 'drafts' ? 'Drafts' : focus === 'acceptedMonth' ? 'Accepted this month' : VIEW_LABELS[view];

  return (
    <div className="stack-l">
      <PageHeader
        title="Proposals"
        sub={`${focusLabel} · ${list.length} shown · ${formatCents(shownValue, { whole: true })} total`}
        stats={[
          { value: waiting.size, label: 'Waiting on client', tone: waiting.size ? 'warn' : undefined, onClick: () => toggleFocus('waiting'), active: focus === 'waiting', testId: 'stat-waiting-on-client' },
          { value: versionRows.filter(acceptedThisMonth).length, label: 'Accepted this month', onClick: () => toggleFocus('acceptedMonth'), active: focus === 'acceptedMonth', testId: 'stat-accepted-this-month' },
          { value: versionRows.filter((r) => r.quote.status === 'open').length, label: 'Drafts', onClick: () => toggleFocus('drafts'), active: focus === 'drafts', testId: 'stat-drafts' },
        ]}
        primaryAction={{ label: 'New proposal', icon: Plus, onClick: () => setCreating(true), testId: 'button-new-proposal' }}
        actions={
          <Button icon={<UserRound aria-hidden />} onClick={() => setForCustomer(true)} data-testid="button-new-for-customer">
            For a customer…
          </Button>
        }
      />
      <div className="fl-ds flex flex-col gap-3 md:flex-row md:flex-wrap md:items-center md:justify-between">
        <DsSegmented<View>
          aria-label="Status filter"
          value={focus ? ('' as View) : view}
          onChange={setView}
          testId="segmented-proposal-view"
          className="max-md:[&>button]:px-2"
          options={(['all', 'active', 'accepted', 'declined'] as const).map((v) => ({ value: v, label: VIEW_LABELS[v], count: count(v) }))}
        />
        <div className="row">
          <div className="input-affix grow" style={{ minWidth: 220 }}>
            <Search size={15} className="affix" aria-hidden />
            <Input aria-label="Search proposals" placeholder="Title, number or client" value={q} onChange={(e) => setQ(e.target.value)} />
          </div>
          <Select sizeVariant="s" aria-label="Sort proposals" value={sort} onChange={(e) => setSort(e.target.value as Sort)} style={{ width: 'auto' }}>
            <option value="newest">Sort: Newest</option>
            <option value="value">Sort: Highest value</option>
            <option value="expiry">Sort: Expiry</option>
          </Select>
          {focus !== 'waiting' && (
            <label className="row small" style={{ gap: 6, minHeight: 32 }}>
              <input type="checkbox" checked={allVersions} onChange={(e) => setAllVersions(e.target.checked)} data-testid="checkbox-all-versions" />
              Older versions too
            </label>
          )}
        </div>
      </div>
      {ws.quotes.length === 0 ? (
        <div className="card fl-ds">
          <DsEmptyState
            icon={FileText}
            title="No proposals yet"
            description="Draft from an open opportunity, start from a saved template, or import a call transcript in Proposal Studio."
            action={<Button variant="primary" onClick={() => setCreating(true)}>New proposal</Button>}
          />
        </div>
      ) : list.length === 0 ? (
        <div className="card fl-ds">
          <DsEmptyState
            title="No proposals match"
            onClearFilter={() => {
              setQ('');
              setView('all');
            }}
            testId="empty-proposals"
          />
        </div>
      ) : phone ? (
        <div className="fl-ds">
          <ListGroup testId="list-proposals">
            {list.map(({ quote, client, total, expired, project }) => (
              <QuoteRow
                key={quote.id}
                quote={quote}
                clientName={client?.name}
                total={total}
                expired={expired}
                extra={[project ? `project ${project.number}` : '', quote.importedFrom === 'dtools' ? 'from D-Tools' : ''].filter(Boolean).join(' · ')}
              />
            ))}
          </ListGroup>
        </div>
      ) : (
        <div className="card table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>Proposal</th>
                <th>Client</th>
                <th>Status</th>
                <th>Valid until</th>
                <th className="r">Total</th>
              </tr>
            </thead>
            <tbody>
              {list.map(({ quote, client, total, expired, project }) => (
                <tr key={quote.id} className={expired ? 'is-expired' : undefined}>
                  <td>
                    <Link className="rowlink" to={`/quotes/${quote.id}`}>
                      {quote.number} <span className="muted">v{quote.version}</span>
                    </Link>
                    <div className="xs muted truncate" style={{ maxWidth: 320 }}>
                      {quote.title}
                      {project ? ` · project ${project.number}` : ''}
                      {quote.importedFrom === 'dtools' ? ' · from D-Tools' : ''}
                    </div>
                  </td>
                  <td className="small">{client?.name ?? '—'}</td>
                  <td>
                    <QuoteStatusBadge status={quote.status} expired={expired} />
                  </td>
                  <td className="num">{formatDateOnly(quote.expiresOn)}</td>
                  <td className="r">
                    <Money cents={total} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {creating && <NewProposalDialog onClose={() => setCreating(false)} />}
      {forCustomer && <CustomerProposalDialog onClose={() => setForCustomer(false)} />}
    </div>
  );
}

function NewProposalDialog({ onClose }: { onClose: () => void }) {
  const ws = useWs();
  const idx = indexWorkspace(ws);
  const navigate = useNavigate();
  const { run, pending } = useCommand();
  const open = ws.opportunities.filter((o) => o.stage !== 'won' && o.stage !== 'lost');
  const [opportunityId, setOpportunityId] = useState(open[0]?.id ?? '');
  const [templateId, setTemplateId] = useState('');
  const [error, setError] = useState<unknown>(null);
  const create = async () => {
    setError(null);
    try {
      const res = templateId ? await run({ type: 'quote.createFromTemplate', opportunityId, templateId }) : await run({ type: 'quote.create', opportunityId });
      onClose();
      navigate(`/quotes/${res.selectedId}`);
    } catch (e) {
      setError(e);
    }
  };
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title="New proposal"
      description="Creates a Draft. Opportunities in New lead or Discovery move to Quoting."
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" pending={pending} disabled={!opportunityId} onClick={create}>
            Create draft
          </Button>
        </>
      }
    >
      <div className="stack">
        {!!error && (
          <Banner kind="danger">
            {errorMessage(error)}
            <IssueList error={error} />
          </Banner>
        )}
        {open.length === 0 ? (
          <Banner kind="warn" action={<Link className="btn btn-s" to="/opportunities?new=1" onClick={onClose}>New opportunity</Link>}>
            Proposals belong to an open opportunity. Won and Lost opportunities cannot get new proposals.
          </Banner>
        ) : (
          <Field label="Opportunity">
            {(p) => (
              <Select {...p} value={opportunityId} onChange={(e) => setOpportunityId(e.target.value)}>
                {open.map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.name} — {idx.clients.get(o.clientId)?.name}
                  </option>
                ))}
              </Select>
            )}
          </Field>
        )}
        <Field label="Start from" hint={ws.templates.length ? undefined : 'Save a template from any proposal’s menu to reuse it here.'}>
          {(p) => (
            <Select {...p} value={templateId} onChange={(e) => setTemplateId(e.target.value)}>
              <option value="">Blank proposal (default scope, terms and 50/40/10 schedule)</option>
              {ws.templates.map((t) => (
                <option key={t.id} value={t.id}>
                  Template: {t.name}
                </option>
              ))}
            </Select>
          )}
        </Field>
        {templateId && (
          <Banner kind="warn" title="Review copied prices">
            Template lines keep the prices saved in the template; they are not repriced from today’s catalog. Check every price before presenting.
            {ws.templates.find((t) => t.id === templateId)?.description ? <div className="xs" style={{ marginTop: 4 }}>{ws.templates.find((t) => t.id === templateId)?.description}</div> : null}
          </Banner>
        )}
      </div>
    </Dialog>
  );
}
