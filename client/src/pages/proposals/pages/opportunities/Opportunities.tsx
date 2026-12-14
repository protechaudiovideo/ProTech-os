import { FileText, FolderKanban, LayoutGrid, List, Plus, Search, Target } from 'lucide-react';
import { useEffect, useMemo, useState, type DragEvent } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { ACTIVE_STAGES, OPPORTUNITY_STAGES, STAGE_LABELS, type OpportunityStage } from '@shared/proposals/constants';
import { formatDateOnly } from '@shared/proposals/dates';
import { centsToInput, formatCents, parseUsdToCents } from '@shared/proposals/money';
import type { Opportunity } from '@shared/proposals/schemas';
import { QuoteStatusBadge, StageBadge } from '../../components/StatusBadges';
import { Banner, Button, Dialog, EmptyState, Field, Input, IssueList, Money, PageHeader, Select, Textarea, useToast } from '../../components/ui';
import { EmptyState as DsEmptyState, Figure, ListGroup, ListRow, Segmented as DsSegmented, useFab, useIsPhone } from '@/components/ds';
import { errorMessage } from '../../lib/api';
import { quoteTotal } from '../../lib/metrics';
import { indexWorkspace, useCommand, useWs } from '../../lib/workspace';
import { useTabStrip } from '@/components/page-chrome';
import './opportunities.css';

type View = 'board' | 'list';
// D-45 redesign: the stage views are a Segmented control (Active, Won, Lost, All); the headline numbers under the title
// are filters too (Open pipeline = Active, Proposals Sent, On Hold). Phones list opportunities as design-system rows.
type StageFilter = 'active' | 'proposal' | 'on_hold' | 'won' | 'lost' | 'all';
const SEGMENTS = ['active', 'won', 'lost', 'all'] as const;
const SEGMENT_LABELS: Record<(typeof SEGMENTS)[number], string> = { active: 'Active', won: 'Won', lost: 'Lost', all: 'All' };

export default function Opportunities() {
  const ws = useWs();
  const idx = indexWorkspace(ws);
  const [params, setParams] = useSearchParams();
  const [view, setView] = useState<View>(() => (localStorage.getItem('fl.opp.view') as View) || 'board');
  const [filter, setFilter] = useState<StageFilter>(() => {
    const s = params.get('stage');
    return s === 'on_hold' || s === 'proposal' || s === 'won' || s === 'lost' || s === 'all' ? s : 'active';
  });
  const [q, setQ] = useState('');
  const [creating, setCreating] = useState(params.get('new') === '1');
  const focusId = params.get('focus');
  const [openId, setOpenId] = useState<string | null>(focusId);
  useEffect(() => setOpenId(focusId), [focusId]);
  useEffect(() => {
    try {
      localStorage.setItem('fl.opp.view', view);
    } catch {
      /* storage unavailable */
    }
  }, [view]);

  const needle = q.trim().toLowerCase();
  const matches = (o: Opportunity) => !needle || o.name.toLowerCase().includes(needle) || (idx.clients.get(o.clientId)?.name ?? '').toLowerCase().includes(needle);
  const filtered = ws.opportunities.filter((o) => {
    if (!matches(o)) return false;
    if (filter === 'all') return true;
    if (filter === 'active') return (ACTIVE_STAGES as readonly string[]).includes(o.stage);
    return o.stage === filter;
  });
  const stagesShown: OpportunityStage[] = filter === 'active' ? [...ACTIVE_STAGES] : filter === 'all' ? [...OPPORTUNITY_STAGES] : [filter];
  const totalBudget = filtered.reduce((a, o) => a + o.budgetCents, 0);
  const phone = useIsPhone();
  useFab({ label: 'New opportunity', icon: Plus, onClick: () => setCreating(true), testId: 'button-fab-new-opportunity' });
  const activeBudget = ws.opportunities.filter((o) => (ACTIVE_STAGES as readonly string[]).includes(o.stage)).reduce((a, o) => a + o.budgetCents, 0);
  const toggle = (f: StageFilter) => setFilter((cur) => (cur === f ? 'active' : f));
  const counts = (s: StageFilter) =>
    ws.opportunities.filter((o) => (s === 'all' ? true : s === 'active' ? (ACTIVE_STAGES as readonly string[]).includes(o.stage) : o.stage === s)).length;

  const closeDetail = () => {
    setOpenId(null);
    if (params.get('focus')) {
      params.delete('focus');
      setParams(params, { replace: true });
    }
  };

  return (
    <div className="stack-l">
      <PageHeader
        title="Opportunities"
        sub={`${filtered.length} shown · ${formatCents(totalBudget, { whole: true })} in budgets`}
        stats={[
          { value: formatCents(activeBudget, { whole: true }), label: `Open pipeline · ${counts('active')}`, onClick: () => setFilter('active'), active: filter === 'active', testId: 'stat-open-pipeline' },
          { value: counts('proposal'), label: STAGE_LABELS.proposal, tone: counts('proposal') ? 'warn' : undefined, onClick: () => toggle('proposal'), active: filter === 'proposal', testId: 'stat-proposals-sent' },
          { value: counts('on_hold'), label: STAGE_LABELS.on_hold, onClick: () => toggle('on_hold'), active: filter === 'on_hold', testId: 'stat-on-hold' },
        ]}
        primaryAction={{ label: 'New opportunity', icon: Plus, onClick: () => setCreating(true), testId: 'button-new-opportunity' }}
      />
      <div className="fl-ds flex flex-col gap-3 md:flex-row md:flex-wrap md:items-center md:justify-between">
        <DsSegmented<StageFilter>
          aria-label="Stage filter"
          value={filter}
          onChange={setFilter}
          className="max-md:[&>button]:px-2"
          testId="segmented-stage-filter"
          options={SEGMENTS.map((v) => ({ value: v, label: SEGMENT_LABELS[v], count: counts(v) }))}
        />
        <div className="row">
          <div className="input-affix grow" style={{ minWidth: 220 }}>
            <Search size={15} className="affix" aria-hidden />
            <Input aria-label="Search opportunities" placeholder="Search name or client" value={q} onChange={(e) => setQ(e.target.value)} />
          </div>
          <DsSegmented<View>
            aria-label="View"
            value={view}
            onChange={setView}
            fill={false}
            options={[
              { value: 'board', label: <><LayoutGrid className="size-3.5" aria-hidden /> Board</> },
              { value: 'list', label: <><List className="size-3.5" aria-hidden /> List</> },
            ]}
          />
        </div>
      </div>

      {ws.opportunities.length === 0 ? (
        <div className="card">
          <EmptyState
            icon={<Target size={22} />}
            title="No opportunities yet"
            action={
              ws.clients.length ? (
                <Button variant="primary" onClick={() => setCreating(true)}>
                  New opportunity
                </Button>
              ) : (
                <Link className="btn btn-primary" to="/clients?new=1">
                  Add a client first
                </Link>
              )
            }
          >
            Opportunities track a prospective job for an existing client from first call to a won project.
          </EmptyState>
        </div>
      ) : view === 'board' ? (
        <Board stages={stagesShown} opportunities={filtered} onOpen={setOpenId} />
      ) : (
        phone ? <OppRows opportunities={filtered} onOpen={setOpenId} /> : <OppTable opportunities={filtered} onOpen={setOpenId} />
      )}

      <CreateOpportunityDialog
        open={creating}
        onOpenChange={(o) => {
          setCreating(o);
          if (!o && params.get('new')) {
            params.delete('new');
            setParams(params, { replace: true });
          }
        }}
        onCreated={(id) => setOpenId(id)}
      />
      {openId && idx.opportunities.get(openId) && <OpportunityDialog opportunity={idx.opportunities.get(openId)!} onClose={closeDetail} />}
    </div>
  );
}

function useLinked(o: Opportunity) {
  const ws = useWs();
  const quotes = ws.quotes.filter((q) => q.opportunityId === o.id).sort((a, b) => a.version - b.version);
  const project = ws.projects.find((p) => p.opportunityId === o.id) ?? null;
  return { quotes, project };
}

function Board({ stages, opportunities, onOpen }: { stages: OpportunityStage[]; opportunities: Opportunity[]; onOpen: (id: string) => void }) {
  const { run } = useCommand();
  const toast = useToast();
  const [dragOver, setDragOver] = useState<OpportunityStage | null>(null);
  // Phones show one stage at a time (UI-035): the picked stage (first one with opportunities until you pick),
  // which follows an opportunity you move.
  const [pick, setPick] = useState<OpportunityStage | null>(null);
  const picked = (pick && stages.includes(pick) ? pick : null) ?? stages.find((s) => opportunities.some((o) => o.stage === s)) ?? stages[0];
  const strip = useTabStrip(picked);
  const move = async (id: string, stage: OpportunityStage) => {
    try {
      await run({ type: 'opportunity.stage', opportunityId: id, stage });
      setPick(stage);
      toast.show({ kind: 'success', message: `Moved to ${STAGE_LABELS[stage]}` });
    } catch (e) {
      toast.show({ kind: 'error', message: errorMessage(e) });
    }
  };
  const onDrop = (stage: OpportunityStage) => (e: DragEvent) => {
    e.preventDefault();
    setDragOver(null);
    const id = e.dataTransfer.getData('text/x-fieldline-opportunity');
    const opp = opportunities.find((o) => o.id === id);
    if (!opp || opp.stage === stage) return;
    if (stage === 'won' || opp.stage === 'won') {
      toast.show({ kind: 'error', message: 'Won is recorded by converting an Accepted proposal into a project.' });
      return;
    }
    void move(id, stage);
  };
  return (
    <>
    {stages.length > 1 && (
      <div ref={strip.ref} {...strip.attrs} className="tab-strip no-scrollbar board-pick" role="tablist" aria-label="Stage">
        {stages.map((s) => (
          <button key={s} type="button" role="tab" aria-selected={s === picked} className="board-pick-chip" onClick={() => setPick(s)}>
            {STAGE_LABELS[s]} <span className="num">{opportunities.filter((o) => o.stage === s).length}</span>
          </button>
        ))}
      </div>
    )}
    <div className="board" style={{ gridTemplateColumns: `repeat(${stages.length}, minmax(240px, 1fr))` }}>
      {stages.map((s) => {
        const list = opportunities.filter((o) => o.stage === s);
        return (
          <section
            key={s}
            className={`board-col ${dragOver === s ? 'drag-over' : ''} ${s === picked ? '' : 'board-col-off'}`}
            aria-label={`${STAGE_LABELS[s]} stage`}
            onDragOver={(e) => {
              if (s === 'won') return;
              e.preventDefault();
              setDragOver(s);
            }}
            onDragLeave={() => setDragOver(null)}
            onDrop={onDrop(s)}
          >
            <header className="board-col-head">
              <span>{STAGE_LABELS[s]}</span>
              <span className="muted xs num">
                {list.length} · {formatCents(list.reduce((a, o) => a + o.budgetCents, 0), { whole: true })}
              </span>
            </header>
            <div className="board-cards">
              {list.length === 0 && <div className="xs muted board-empty">No opportunities</div>}
              {list.map((o) => (
                <OppCard key={o.id} o={o} onOpen={onOpen} onMove={move} />
              ))}
            </div>
          </section>
        );
      })}
    </div>
    </>
  );
}

function OppCard({ o, onOpen, onMove }: { o: Opportunity; onOpen: (id: string) => void; onMove: (id: string, s: OpportunityStage) => void }) {
  const ws = useWs();
  const client = ws.clients.find((c) => c.id === o.clientId);
  const { quotes, project } = useLinked(o);
  const latest = quotes[quotes.length - 1];
  const movable = o.stage !== 'won';
  return (
    <article
      className="card opp-card"
      draggable={movable}
      onDragStart={(e) => {
        e.dataTransfer.setData('text/x-fieldline-opportunity', o.id);
        e.dataTransfer.effectAllowed = 'move';
      }}
    >
      <button type="button" className="opp-card-main" onClick={() => onOpen(o.id)}>
        <span className="opp-name">{o.name}</span>
        <span className="xs muted truncate">{client?.name}</span>
        <span className="row xs" style={{ gap: 8, marginTop: 6 }}>
          {o.budgetCents > 0 && <span className="num" style={{ fontWeight: 700 }}>{formatCents(o.budgetCents, { whole: true })}</span>}
          {o.targetDate && <span className="muted">Decision {formatDateOnly(o.targetDate)}</span>}
        </span>
        {(latest || project) && (
          <span className="row xs muted" style={{ gap: 8, marginTop: 4 }}>
            {latest && (
              <span className="row" style={{ gap: 4 }}>
                <FileText size={12} aria-hidden /> {quotes.length} version{quotes.length === 1 ? '' : 's'}
              </span>
            )}
            {project && (
              <span className="row" style={{ gap: 4 }}>
                <FolderKanban size={12} aria-hidden /> {project.number}
              </span>
            )}
          </span>
        )}
      </button>
      {movable && (
        <label className="opp-move">
          <span className="sr-only">Move {o.name} to stage</span>
          <Select sizeVariant="s" value={o.stage} onChange={(e) => onMove(o.id, e.target.value as OpportunityStage)} aria-label={`Stage for ${o.name}`}>
            {OPPORTUNITY_STAGES.filter((s) => s !== 'won').map((s) => (
              <option key={s} value={s}>
                {STAGE_LABELS[s]}
              </option>
            ))}
          </Select>
        </label>
      )}
    </article>
  );
}

function OppRows({ opportunities, onOpen }: { opportunities: Opportunity[]; onOpen: (id: string) => void }) {
  const ws = useWs();
  const idx = indexWorkspace(ws);
  if (!opportunities.length) return <div className="card fl-ds"><DsEmptyState title="No opportunities match" /></div>;
  return (
    <div className="fl-ds">
      <ListGroup testId="list-opportunities">
        {opportunities.map((o) => {
          const versions = ws.quotes.filter((q) => q.opportunityId === o.id).length;
          const project = idx.projectByOpportunity.get(o.id);
          const meta = [
            idx.clients.get(o.clientId)?.name,
            o.targetDate ? `Decision ${formatDateOnly(o.targetDate)}` : '',
            versions ? `${versions} version${versions === 1 ? '' : 's'}` : 'No proposals',
            project?.number,
          ].filter(Boolean).join(' · ');
          return (
            <ListRow
              key={o.id}
              title={o.name}
              meta={meta}
              onClick={() => onOpen(o.id)}
              testId={`row-opportunity-${o.id}`}
              end={
                <span className="flex flex-col items-end gap-1">
                  {o.budgetCents > 0 && <Figure>{formatCents(o.budgetCents, { whole: true })}</Figure>}
                  <StageBadge stage={o.stage} />
                </span>
              }
            />
          );
        })}
      </ListGroup>
    </div>
  );
}

function OppTable({ opportunities, onOpen }: { opportunities: Opportunity[]; onOpen: (id: string) => void }) {
  const ws = useWs();
  const idx = indexWorkspace(ws);
  if (!opportunities.length) return <div className="card"><EmptyState title="No opportunities match" /></div>;
  return (
    <div className="card table-wrap">
      <table className="table">
        <thead>
          <tr>
            <th>Opportunity</th>
            <th>Client</th>
            <th>Stage</th>
            <th className="r">Budget</th>
            <th>Decision date</th>
            <th>Proposals</th>
          </tr>
        </thead>
        <tbody>
          {opportunities.map((o) => {
            const quotes = ws.quotes.filter((q) => q.opportunityId === o.id);
            const project = idx.projectByOpportunity.get(o.id);
            return (
              <tr key={o.id}>
                <td>
                  <button type="button" className="linklike rowlink" onClick={() => onOpen(o.id)}>
                    {o.name}
                  </button>
                </td>
                <td>{idx.clients.get(o.clientId)?.name}</td>
                <td>
                  <StageBadge stage={o.stage} />
                </td>
                <td className="r">
                  <Money cents={o.budgetCents} whole />
                </td>
                <td className="num">{formatDateOnly(o.targetDate) || <span className="muted">—</span>}</td>
                <td className="small">
                  {quotes.length ? `${quotes.length} version${quotes.length === 1 ? '' : 's'}` : <span className="muted">None</span>}
                  {project && (
                    <>
                      {' · '}
                      <Link to={`/projects/${project.id}`}>{project.number}</Link>
                    </>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function CreateOpportunityDialog({ open, onOpenChange, onCreated }: { open: boolean; onOpenChange: (o: boolean) => void; onCreated: (id: string) => void }) {
  const ws = useWs();
  const { run, pending } = useCommand();
  const [form, setForm] = useState({ clientId: '', name: '', budget: '', targetDate: '', notes: '' });
  const [error, setError] = useState<unknown>(null);
  const [budgetError, setBudgetError] = useState<string | null>(null);
  useEffect(() => {
    if (open) setError(null);
  }, [open]);
  const sortedClients = useMemo(() => [...ws.clients].sort((a, b) => a.name.localeCompare(b.name)), [ws.clients]);
  const submit = async () => {
    setError(null);
    let budgetCents = 0;
    try {
      budgetCents = parseUsdToCents(form.budget) ?? 0;
      setBudgetError(null);
    } catch (e) {
      setBudgetError(errorMessage(e));
      return;
    }
    try {
      const res = await run({ type: 'opportunity.create', clientId: form.clientId, name: form.name, budgetCents, targetDate: form.targetDate, notes: form.notes });
      setForm({ clientId: '', name: '', budget: '', targetDate: '', notes: '' });
      onOpenChange(false);
      if (res.selectedId) onCreated(res.selectedId);
    } catch (e) {
      setError(e);
    }
  };
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title="New opportunity"
      description="Starts as a New lead. Creating a proposal moves it to Quoting."
      footer={
        <>
          <Button onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button variant="primary" pending={pending} disabled={!form.clientId || !form.name.trim()} onClick={submit}>
            Create opportunity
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
        {ws.clients.length === 0 ? (
          <Banner kind="warn" action={<Link className="btn btn-s" to="/clients?new=1">Add client</Link>}>
            Add a client before creating an opportunity.
          </Banner>
        ) : (
          <Field label="Client">
            {(p) => (
              <Select {...p} value={form.clientId} onChange={(e) => setForm({ ...form, clientId: e.target.value })}>
                <option value="">Choose a client…</option>
                {sortedClients.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </Select>
            )}
          </Field>
        )}
        <Field label="Opportunity name" hint="e.g. Lakeview residence — whole-home audio and network">
          {(p) => <Input {...p} value={form.name} maxLength={180} onChange={(e) => setForm({ ...form, name: e.target.value })} />}
        </Field>
        <div className="grid-2">
          <Field label="Budget (USD, optional)" error={budgetError}>
            {(p) => (
              <div className="input-affix">
                <span className="affix">$</span>
                <Input {...p} inputMode="decimal" value={form.budget} onChange={(e) => setForm({ ...form, budget: e.target.value })} />
              </div>
            )}
          </Field>
          <Field label="Target decision date">{(p) => <Input {...p} type="date" value={form.targetDate} onChange={(e) => setForm({ ...form, targetDate: e.target.value })} />}</Field>
        </div>
        <Field label="Notes">{(p) => <Textarea {...p} rows={3} value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} />}</Field>
      </div>
    </Dialog>
  );
}

function OpportunityDialog({ opportunity: o, onClose }: { opportunity: Opportunity; onClose: () => void }) {
  const ws = useWs();
  const navigate = useNavigate();
  const toast = useToast();
  const { run, pending } = useCommand();
  const { quotes, project } = useLinked(o);
  const clientLocked = o.stage === 'won' || quotes.some((q) => q.status === 'presented' || q.status === 'accepted');
  const [form, setForm] = useState({ name: o.name, clientId: o.clientId, budget: o.budgetCents ? centsToInput(o.budgetCents) : '', targetDate: o.targetDate, notes: o.notes });
  const [error, setError] = useState<unknown>(null);
  // Revision reviewed in this editor; another tab's or an agent's change to this opportunity yields a conflict instead of an overwrite.
  const [baseRevision, setBaseRevision] = useState(ws.revision);
  const dirty = form.name !== o.name || form.clientId !== o.clientId || form.targetDate !== o.targetDate || form.notes !== o.notes || form.budget !== (o.budgetCents ? centsToInput(o.budgetCents) : '');
  const closed = o.stage === 'won' || o.stage === 'lost';

  const save = async () => {
    setError(null);
    try {
      const budgetCents = parseUsdToCents(form.budget) ?? 0;
      const res = await run(
        { type: 'opportunity.update', opportunityId: o.id, name: form.name, budgetCents, targetDate: form.targetDate, notes: form.notes, ...(form.clientId !== o.clientId ? { clientId: form.clientId } : {}) },
        { revision: baseRevision },
      );
      setBaseRevision(res.revision);
      toast.show({ kind: 'success', message: 'Opportunity saved' });
    } catch (e) {
      setError(e);
    }
  };
  const setStage = async (stage: OpportunityStage) => {
    setError(null);
    try {
      const res = await run({ type: 'opportunity.stage', opportunityId: o.id, stage });
      if (!dirty) setBaseRevision(res.revision);
      toast.show({ kind: 'success', message: `${o.name}: ${STAGE_LABELS[stage]}` });
    } catch (e) {
      setError(e);
    }
  };
  const newProposal = async () => {
    setError(null);
    try {
      const res = await run({ type: 'quote.create', opportunityId: o.id });
      onClose();
      navigate(`/quotes/${res.selectedId}`);
    } catch (e) {
      setError(e);
    }
  };

  return (
    <Dialog
      open
      wide
      onOpenChange={(open) => !open && onClose()}
      title={o.name}
      description={<span className="row" style={{ gap: 8 }}><StageBadge stage={o.stage} /> {ws.clients.find((c) => c.id === o.clientId)?.name}</span>}
      footer={
        <>
          {!closed && (
            <Button variant="ghost" onClick={() => setStage('lost')} disabled={pending}>
              Mark lost
            </Button>
          )}
          {o.stage === 'lost' && (
            <Button onClick={() => setStage('discovery')} disabled={pending}>
              Reopen
            </Button>
          )}
          <span className="grow" />
          <Button onClick={onClose}>Close</Button>
          <Button variant="primary" pending={pending} disabled={!dirty || !form.name.trim()} onClick={save}>
            Save changes
          </Button>
        </>
      }
    >
      <div className="opp-detail">
        <div className="stack">
          {!!error && (
            <Banner kind="danger">
              {errorMessage(error)}
              <IssueList error={error} />
            </Banner>
          )}
          <Field label="Name">{(p) => <Input {...p} value={form.name} maxLength={180} onChange={(e) => setForm({ ...form, name: e.target.value })} />}</Field>
          <Field label="Client" hint={clientLocked ? 'Locked: a proposal was presented/accepted or the opportunity is Won.' : undefined}>
            {(p) => (
              <Select {...p} value={form.clientId} disabled={clientLocked} onChange={(e) => setForm({ ...form, clientId: e.target.value })}>
                {ws.clients.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <div className="grid-2">
            <Field label="Budget (USD)">
              {(p) => (
                <div className="input-affix">
                  <span className="affix">$</span>
                  <Input {...p} inputMode="decimal" value={form.budget} onChange={(e) => setForm({ ...form, budget: e.target.value })} />
                </div>
              )}
            </Field>
            <Field label="Target decision date">{(p) => <Input {...p} type="date" value={form.targetDate} onChange={(e) => setForm({ ...form, targetDate: e.target.value })} />}</Field>
          </div>
          <Field label="Notes">{(p) => <Textarea {...p} rows={4} value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} />}</Field>
          {o.stage !== 'won' && (
            <Field label="Stage" hint="Won is recorded by converting an Accepted proposal into a project.">
              {(p) => (
                <Select {...p} value={o.stage} disabled={pending} onChange={(e) => setStage(e.target.value as OpportunityStage)}>
                  {OPPORTUNITY_STAGES.filter((s) => s !== 'won').map((s) => (
                    <option key={s} value={s}>
                      {STAGE_LABELS[s]}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
          )}
        </div>
        <aside className="stack">
          <div className="row-between">
            <h3 style={{ fontSize: 'var(--fl-text-m)' }}>Proposals</h3>
            <Button size="s" icon={<Plus aria-hidden />} disabled={closed || pending} onClick={newProposal} title={closed ? 'Won and Lost opportunities cannot get new proposals' : undefined}>
              New proposal
            </Button>
          </div>
          {quotes.length === 0 ? (
            <p className="small muted">No proposals yet.</p>
          ) : (
            <ul className="linked-list">
              {quotes.map((q) => (
                <li key={q.id}>
                  <Link to={`/quotes/${q.id}`} onClick={onClose}>
                    <span className="grow truncate">
                      <strong>{q.number}</strong> v{q.version}
                    </span>
                    <QuoteStatusBadge status={q.status} />
                    <Money cents={quoteTotal(q)} className="small" />
                  </Link>
                </li>
              ))}
            </ul>
          )}
          {project ? (
            <Banner kind="success" title={`Project ${project.number}`} action={<Link className="btn btn-s" to={`/projects/${project.id}`} onClick={onClose}>Open</Link>}>
              Converted from an accepted proposal.
            </Banner>
          ) : null}
          {o.stage === 'lost' && <Banner kind="warn">Reopen this opportunity before creating new proposal versions.</Banner>}
        </aside>
      </div>
    </Dialog>
  );
}
