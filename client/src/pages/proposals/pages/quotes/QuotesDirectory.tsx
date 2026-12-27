import { SearchField } from '@/components/ui/search-field';
import { useIsPhone } from '@/components/ds/use-phone';
import { Table } from '@/components/ui/table';
import { Checkbox } from '@/components/ui/checkbox';
import { DirectoryTools } from '../../components/DirectoryTools';
import { matchesOpportunity, opportunityRows } from '@shared/proposals/opportunities';
import { HistoryLink } from '../ProposalHistory';
import { FileText, UserRound } from 'lucide-react';
import { ConstructionOptions, CustomerProposalDialog } from '../../components/protech/CustomerProposalDialog';
import '../../components/protech/protech-os.css';
import { useMemo, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { QUOTE_STATUSES, QUOTE_STATUS_LABELS, type QuoteStatus } from '@shared/proposals/constants';
import { formatDateOnly } from '@shared/proposals/dates';
import { formatCents } from '@shared/proposals/money';
import { QuoteStatusBadge } from '../../components/StatusBadges';
import { ButtonLink, Banner, Button, Dialog, EmptyState, Field, IssueList, Money, PageHeader, Segmented, Select } from '../../components/ui';
import { errorMessage } from '../../lib/api';
import { isQuoteExpired, latestVersions, presentedAwaiting, quoteTotal, versionKey } from '../../lib/metrics';
import { indexWorkspace, useCommand, useWs } from '../../lib/workspace';

type Filter = 'all' | QuoteStatus;
type Sort = 'newest' | 'value' | 'expiry';

export default function QuotesDirectory() {
  const phone = useIsPhone();
  const ws = useWs();
  const idx = indexWorkspace(ws);
  const [params, setParams] = useSearchParams();
  const initial = params.get('status');
  const [filter, setFilter] = useState<Filter>((QUOTE_STATUSES as readonly string[]).includes(initial ?? '') ? (initial as QuoteStatus) : 'all');
  const [sort, setSort] = useState<Sort>('newest');
  const [q, setQ] = useState('');
  // Like D-Tools: one row per proposal (its latest version) unless older versions are asked for.
  const [allVersions, setAllVersions] = useState(false);
  const waitingOnly = params.get('waiting') === '1';
  const creating = params.get('new') === '1';
  const [forCustomer, setForCustomer] = useState(params.get('customer') === '1');
  const setCreating = (open: boolean) => {
    if (open) params.set('new', '1');
    else params.delete('new');
    setParams(params, { replace: true });
  };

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
  const shownRows = rows.filter((r) => (waitingOnly ? waiting.has(r.quote.id) : allVersions || r.quote.version === latest.get(versionKey(r.quote))));
  const needle = q.trim().toLowerCase();
  const list = shownRows
    .filter((r) => filter === 'all' || r.quote.status === filter)
    .filter((r) => !needle || [r.quote.title, r.quote.number, r.client?.name ?? ''].some((f) => f.toLowerCase().includes(needle)))
    .sort((a, b) => {
      if (sort === 'value') return b.total - a.total;
      if (sort === 'expiry') return (a.quote.expiresOn || '9999').localeCompare(b.quote.expiresOn || '9999');
      return b.quote.createdAt.localeCompare(a.quote.createdAt);
    });
  const count = (f: Filter) => shownRows.filter((r) => f === 'all' || r.quote.status === f).length;
  const shownValue = list.reduce((a, r) => a + r.total, 0);
  const amount = `${formatCents(shownValue, { whole: true })} total`;
  const summary = `${list.length} shown · ${amount}`;

  return (
    <div className="stack-l">
      <DirectoryTools label="Search proposals" value={q} setValue={setQ} create={{ label: 'New proposal', open: () => setCreating(true) }} />
      <PageHeader
        title="Proposals"
        sub={phone ? undefined : summary}
        actions={!phone && <HistoryLink />}
      />
      <div className="row-between dir-controls quote-controls">
        <Segmented<Filter>
          className="seg-bar"
          label="Status filter"
          mobileSummary={<><span className="grow">{filter === 'all' && !needle ? amount : summary}</span><HistoryLink /></>}
          value={filter}
          onChange={setFilter}
          options={[{ id: 'all' as Filter, label: 'All', count: count('all') }, ...QUOTE_STATUSES.map((s) => ({ id: s as Filter, label: QUOTE_STATUS_LABELS[s], count: count(s) }))]}
        />
        <div className="row dir-tools">
          {waitingOnly ? (
            <Button onClick={() => { params.delete('waiting'); setParams(params, { replace: true }); }} data-testid="button-show-all-proposals">
              Waiting on the client only · show all
            </Button>
          ) : (
            <label className="row small dir-versions" style={{ gap: 6 }}>
              <Checkbox checked={allVersions} onChange={(e) => setAllVersions(e.target.checked)} data-testid="checkbox-all-versions" />
              Older versions
            </label>
          )}
          <Select sizeVariant="s" className="dir-sort w-auto" aria-label="Sort proposals" value={sort} onChange={(e) => setSort(e.target.value as Sort)}>
            <option value="newest">Sort: Newest</option>
            <option value="value">Sort: Highest value</option>
            <option value="expiry">Sort: Expiry</option>
          </Select>
        </div>
      </div>
      {ws.quotes.length === 0 ? (
        <div className="card">
          <EmptyState icon={<FileText size={22} />} title="No proposals yet">
            Draft from an open opportunity, start from a saved template, or import a call transcript in Proposal Studio.
          </EmptyState>
        </div>
      ) : list.length === 0 ? (
        <div className="card">
          <EmptyState title="No proposals match" />
        </div>
      ) : (
        <div className="card table-wrap">
          <Table layout="directory" phoneCards density="compact" className="dir-table">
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
                <tr key={quote.id} style={expired ? { background: 'color-mix(in srgb, var(--fl-signal-soft) 55%, transparent)' } : undefined}>
                  <td>
                    <Link className="rowlink" to={`/quotes/${quote.id}`}>
                      {quote.number} <span className="muted">v{quote.version}</span>
                    </Link>
                    <div className="xs muted truncate dir-title" style={{ maxWidth: 320 }}>
                      {quote.title}
                      {project ? ` · project ${project.number}` : ''}
                    </div>
                  </td>
                  <td className="small dir-client">{client?.name ?? '—'}</td>
                  <td data-phone="end2">
                    <QuoteStatusBadge status={quote.status} expired={expired} />
                  </td>
                  <td className="num" data-phone="hide">{formatDateOnly(quote.expiresOn)}</td>
                  <td className="r" data-phone="end">
                    <Money cents={total} />
                  </td>
                </tr>
              ))}
            </tbody>
          </Table>
        </div>
      )}
      {creating && <NewProposalDialog onClose={() => setCreating(false)} onCustomer={() => { setCreating(false); setForCustomer(true); }} />}
      {forCustomer && <CustomerProposalDialog onClose={() => setForCustomer(false)} />}
    </div>
  );
}

function NewProposalDialog({ onClose, onCustomer }: { onClose: () => void; onCustomer: () => void }) {
  const ws = useWs();
  const rows = useMemo(() => opportunityRows(ws.opportunities, ws.clients, ws.quotes), [ws]);
  const navigate = useNavigate();
  const { run, pending } = useCommand();
  const open = rows.filter((o) => o.stage !== 'won' && o.stage !== 'lost');
  const [search, setSearch] = useState('');
  const [opportunityId, setOpportunityId] = useState(open.length === 1 ? open[0].id : '');
  const choices = open.filter(o => matchesOpportunity(o, search.trim().toLowerCase()));
  const selected = choices.find(o => o.id === opportunityId);
  const [templateId, setTemplateId] = useState('');
  const [constructionType, setConstructionType] = useState<'existing' | 'new_construction'>('existing');
  const [error, setError] = useState<unknown>(null);
  const create = async () => {
    setError(null);
    try {
      const res = templateId ? await run({ type: 'quote.createFromTemplate', opportunityId, templateId }) : await run({ type: 'quote.create', opportunityId, constructionType });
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
      pinnedHeader
      focusTitle
      description="Creates a draft and moves new opportunities and those in Discovery to Quoting."
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" pending={pending} disabled={!selected} onClick={create}>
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
        <Button icon={<UserRound aria-hidden />} onClick={onCustomer} data-testid="button-new-for-customer">Start from a client</Button>
        <p className="small muted">Or use an existing opportunity</p>
        {open.length === 0 ? (
          <Banner kind="warn" action={<ButtonLink size="s"><Link to="/opportunities?new=1" onClick={onClose}>New opportunity</Link></ButtonLink>}>
            No open opportunities. Start from a client or create an opportunity.
          </Banner>
        ) : (
          <>
          <Field label="Search by job or client">
            {p => <SearchField label="Search by job or client" placeholder="" {...p} value={search} onChange={e => { setSearch(e.target.value); setOpportunityId(''); }} />}
          </Field>
          <Field label="Opportunity">
            {(p) => (
              <Select {...p} value={opportunityId} onChange={(e) => setOpportunityId(e.target.value)}>
                <option value="">{choices.length ? 'Choose an opportunity…' : 'No matches'}</option>
                {choices.map((o) => (
                  <option key={o.id} value={o.id}>
                    {[o.clientName, o.jobName].filter(Boolean).join(' — ')}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          </>
        )}
        {!templateId && <Field label="Construction type">
          {p => <Select {...p} value={constructionType} data-testid="select-blank-construction"
            onChange={e => setConstructionType(e.target.value as typeof constructionType)}>
            <ConstructionOptions existing="existing" newBuild="new_construction" />
          </Select>}
        </Field>}
        <Field label="Start from" hint={ws.templates.length ? undefined : 'Save a template from any proposal’s menu to reuse it here.'}>
          {(p) => (
            <Select {...p} value={templateId} onChange={(e) => setTemplateId(e.target.value)}>
              <option value="">Blank proposal</option>
              {ws.templates.map((t) => (
                <option key={t.id} value={t.id}>
                  Template: {t.name}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <div role="status" className="[overflow-wrap:anywhere]">
          {selected ? <><strong>{selected.clientName}</strong><div>{selected.jobName}</div></>
            : open.length > 0 && `${choices.length} matching opportunities`}
        </div>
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
