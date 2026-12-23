import { ChevronDown, FileText, FolderKanban, LayoutGrid, List, Plus, Search, Target } from 'lucide-react';
import { useEffect, useMemo, useState, type DragEvent } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { ACTIVE_STAGES, OPPORTUNITY_STAGES, STAGE_LABELS, type OpportunityStage } from '@shared/proposals/constants';
import { formatDateOnly } from '@shared/proposals/dates';
import type { Opportunity } from '@shared/proposals/schemas';
import { QuoteStatusBadge, StageBadge } from '../../components/StatusBadges';
import { Banner, Button, Dialog, EmptyState, Field, Input, IssueList, Money, PageHeader, Segmented, Select, Textarea, useToast } from '../../components/ui';
import { errorMessage } from '../../lib/api';
import { quoteTotal } from '../../lib/metrics';
import { indexWorkspace, useCommand, useWs } from '../../lib/workspace';
import { useIsPhone } from '@/components/ds/use-phone';
import { useGlassHost } from '@/components/ui/glass';
import { GlassLens } from '@/components/liquid-glass/glass-lens';
import { SlidingHighlight } from '@/components/ui/sliding-highlight';
import { useTabStrip } from '@/components/page-chrome';
import { VisitPanel, visitTitle } from './VisitPanel';
import './opportunities.css';

type View = 'board' | 'list';
type StageFilter = 'active' | 'on_hold' | 'won' | 'lost' | 'all';

export default function Opportunities() {
  const ws = useWs();
  const idx = indexWorkspace(ws);
  const [params, setParams] = useSearchParams();
  const phone = useIsPhone();
  const [view, setView] = useState<View>(() => (localStorage.getItem('fl.opp.view') as View) || 'board');
  const [filter, setFilter] = useState<StageFilter>(() => {
    const s = params.get('stage');
    return s === 'on_hold' || s === 'won' || s === 'lost' || s === 'all' ? s : 'active';
  });
  const [q, setQ] = useState('');
  const [creating, setCreating] = useState(false);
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
  const results = needle ? ws.opportunities.filter(matches) : ws.opportunities;
  const filtered = results.filter((o) => {
    if (filter === 'all') return true;
    if (filter === 'active') return (ACTIVE_STAGES as readonly string[]).includes(o.stage);
    return o.stage === filter;
  });
  const stagesShown: OpportunityStage[] = filter === 'active' ? [...ACTIVE_STAGES] : filter === 'all' ? [...OPPORTUNITY_STAGES] : [filter];
  const counts = (s: StageFilter) =>
    (phone ? results : ws.opportunities).filter((o) => (s === 'all' ? true : s === 'active' ? (ACTIVE_STAGES as readonly string[]).includes(o.stage) : o.stage === s)).length;

  const closeDetail = () => {
    setOpenId(null);
    if (params.get('focus')) {
      params.delete('focus');
      setParams(params, { replace: true });
    }
  };

  return (
    <div className="stack-l opp-directory">
      {!phone && <PageHeader
        title="Opportunities"
        sub={`${filtered.length} shown`}
        actions={
          <Button variant="primary" icon={<Plus aria-hidden />} onClick={() => setCreating(true)}>
            New opportunity
          </Button>
        }
      />}
      <div className="row-between dir-controls">
        <div className="row dir-filter">
          <Segmented<StageFilter>
            className={phone ? 'opp-status' : 'seg-bar'}
            label="Stage filter"
            value={filter}
            onChange={setFilter}
            options={[
              { id: 'active', label: 'Active', count: counts('active') },
              { id: 'on_hold', label: 'On Hold', count: counts('on_hold') },
              { id: 'won', label: 'Won', count: counts('won') },
              { id: 'lost', label: 'Lost', count: counts('lost') },
              { id: 'all', label: 'All', count: counts('all') },
            ]}
          />
        </div>
        <div className="row dir-tools">
          {phone && <span className="sr-only" role="status">{filtered.length} shown</span>}
          <div className="input-affix dir-search" style={{ minWidth: 220 }}>
            <Search size={15} className="affix" aria-hidden />
            <Input aria-label="Search opportunities" placeholder="Search name or client" value={q} onChange={(e) => setQ(e.target.value)} />
          </div>
          <Segmented<View>
            label="View"
            value={view}
            onChange={setView}
            options={[
              { id: 'board', label: <span className="row" style={{ gap: 4 }}><LayoutGrid size={14} aria-hidden /> Board</span> },
              { id: 'list', label: <span className="row" style={{ gap: 4 }}><List size={14} aria-hidden /> List</span> },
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
        <OppTable opportunities={filtered} onOpen={setOpenId} />
      )}

      <CreateOpportunityDialog
        open={creating || params.get('new') === '1'}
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
      <StagePicker stages={stages} opportunities={opportunities} picked={picked} onPick={setPick} />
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
                {list.length}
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

// The five active stages fit one row. All has eight stages, so leave horizontal swipes to
// the scroller there (GlassLens uses those gestures for dragging its selection).
function StagePicker({ stages, opportunities, picked, onPick }: {
  stages: OpportunityStage[]; opportunities: Opportunity[]; picked: OpportunityStage; onPick: (stage: OpportunityStage) => void;
}) {
  const strip = useTabStrip(picked);
  const phone = useIsPhone();
  const scrollable = stages.length > ACTIVE_STAGES.length;
  const glass = useGlassHost<HTMLDivElement>(phone && !scrollable);
  return (
    <div ref={strip.ref} {...strip.attrs} className="tab-strip no-scrollbar board-pick">
      <div ref={glass.ref} className="opp-stage-track" role="tablist" aria-label="Stage"
        data-glass-host={glass.on ? '' : undefined} style={{ minWidth: scrollable ? stages.length * 76 : undefined }}>
        {glass.on
          ? <GlassLens value={picked} orientation="horizontal" disabled={glass.covered} />
          : <SlidingHighlight index={stages.indexOf(picked)} count={stages.length} />}
        {stages.map((s) => {
          const count = opportunities.filter((o) => o.stage === s).length;
          const label = s === 'new' ? 'New' : s === 'proposal' ? 'Sent' : STAGE_LABELS[s];
          return (
            <button key={s} type="button" role="tab" aria-label={`${s === 'new' ? 'New opportunities' : STAGE_LABELS[s]} ${count}`}
              aria-selected={s === picked} className="board-pick-chip" onClick={() => onPick(s)}>
              {glass.on && s === picked && <span aria-hidden data-glass-highlight="" />}
              <span>{label}</span>
              <span className="num">{count}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

function VisitSummary({ opportunity: o }: { opportunity: Opportunity }) {
  if (o.siteAddress === undefined || o.stage === 'won' || o.stage === 'lost') return null;
  return <span className="xs muted block">
    {visitTitle({ result: o.visitResult ?? 'booked', visitOn: o.visitOn ?? null })}
    {!o.siteAddress && <strong> · Review site</strong>}
  </span>;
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
        <VisitSummary opportunity={o} />
        {o.targetDate && <span className="xs muted opp-date">Decision {formatDateOnly(o.targetDate)}</span>}
        {(latest || project) && (
          <span className="row xs muted opp-linked" style={{ gap: 8, marginTop: 4 }}>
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
          <span aria-hidden className="opp-stage-label">
            {o.stage === 'proposal' ? 'Sent' : STAGE_LABELS[o.stage]} <ChevronDown size={13} />
          </span>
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

function OppTable({ opportunities, onOpen }: { opportunities: Opportunity[]; onOpen: (id: string) => void }) {
  const ws = useWs();
  const idx = indexWorkspace(ws);
  if (!opportunities.length) return <div className="card"><EmptyState title="No opportunities match" /></div>;
  return (
    <div className="card table-wrap">
      <table className="table opp-table" data-phone-cards>
        <thead>
          <tr>
            <th>Opportunity</th>
            <th>Client</th>
            <th>Stage</th>
            <th>Decision date</th>
            <th>Proposals</th>
          </tr>
        </thead>
        <tbody>
          {opportunities.map((o) => {
            const quotes = ws.quotes.filter((q) => q.opportunityId === o.id).sort((a,b) => b.version - a.version);
            const project = idx.projectByOpportunity.get(o.id);
            return (
              <tr key={o.id}>
                <td>
                  <button type="button" className="linklike rowlink" onClick={() => onOpen(o.id)}>
                    <span className="opp-name">{o.name}</span>
                    <VisitSummary opportunity={o} />
                  </button>
                </td>
                <td className="opp-client">{idx.clients.get(o.clientId)?.name}{o.targetDate && <span className="md:hidden"> · {formatDateOnly(o.targetDate)}</span>}</td>
                <td data-phone="end">
                  <StageBadge stage={o.stage} />
                </td>
                <td className="num" data-phone="hide">{formatDateOnly(o.targetDate) || <span className="muted">—</span>}</td>
                <td className="small" data-phone="end2">
                  {quotes.length ? <Link to={'/quotes/' + quotes[0]!.id}>{quotes.length === 1 ? 'Proposal' : quotes.length + ' versions'}</Link> : <span className="muted max-md:hidden">None</span>}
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
  const [form, setForm] = useState({ clientId: '', name: '', targetDate: '', notes: '' });
  const [error, setError] = useState<unknown>(null);
  useEffect(() => {
    if (open) setError(null);
  }, [open]);
  const [search, setSearch] = useState('');
  const [choosing, setChoosing] = useState(false);
  const [highlight, setHighlight] = useState(0);
  useEffect(() => { if (!open) { setSearch(''); setChoosing(false); setHighlight(0); } }, [open]);
  const sortedClients = useMemo(() => [...ws.clients].sort((a, b) => a.name.localeCompare(b.name)), [ws.clients]);
  const needle = search.trim().toLowerCase();
  const matches = sortedClients.filter(c => [c.name, c.email, c.contact, c.phone].some(value => value?.toLowerCase().includes(needle)));
  const selectedClient = sortedClients.find(c => c.id === form.clientId);
  const choose = (id: string) => {
    setForm(f => ({ ...f, clientId: id }));
    setSearch('');
    setHighlight(0);
    setChoosing(false);
  };
  useEffect(() => {
    if (choosing) document.getElementById('opp-client-' + highlight)?.scrollIntoView({block: 'nearest'});
  }, [choosing, highlight]);
  const submit = async () => {
    setError(null);
    try {
      const res = await run({ type: 'opportunity.create', clientId: form.clientId, name: form.name, targetDate: form.targetDate, notes: form.notes });
      setForm({ clientId: '', name: '', targetDate: '', notes: '' });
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
      pinnedHeader
      focusTitle
      title="New opportunity"
      description="Creating a proposal moves this opportunity to Quoting."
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
          <>
            <div className="stack" style={{gap: 4}} onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget)) setChoosing(false); }}>
              <Field label="Client">
                {(p) => <Input {...p} role="combobox" autoComplete="off" aria-autocomplete="list"
                  aria-expanded={choosing} aria-controls={choosing ? 'opp-clients' : undefined}
                  aria-activedescendant={choosing && matches[highlight] ? 'opp-client-' + highlight : undefined}
                  placeholder="Name, contact, email or phone"
                  value={selectedClient?.name ?? search}
                  onFocus={e => { e.currentTarget.select(); setChoosing(true); }}
                  onClick={() => setChoosing(true)}
                  onChange={e => {
                    setSearch(e.target.value);
                    setForm({ ...form, clientId: '' });
                    setHighlight(0);
                    setChoosing(true);
                  }}
                  onKeyDown={e => {
                    if (e.key === 'Escape' && choosing) {
                      e.preventDefault(); e.stopPropagation(); setChoosing(false);
                    } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
                      e.preventDefault();
                      setChoosing(true);
                      setHighlight(i => Math.max(0, Math.min(matches.length - 1, choosing ? i + (e.key === 'ArrowDown' ? 1 : -1) : 0)));
                    } else if (e.key === 'Enter' && choosing && !e.nativeEvent.isComposing) {
                      e.preventDefault();
                      const match = matches[highlight];
                      if (match) choose(match.id);
                    } else if (e.key === 'Tab') setChoosing(false);
                  }} />}
              </Field>
              {choosing && <div id="opp-clients" aria-label="Matching clients" role="listbox" style={{maxHeight:'min(28dvh,240px)', overflowY:'auto'}}>
                {matches.map((c,i) => (
                  <button key={c.id} type="button" role="option" aria-selected={c.id === form.clientId}
                    id={'opp-client-' + i} tabIndex={-1} onMouseDown={e => e.preventDefault()} onClick={() => choose(c.id)}
                    style={{width:'100%', padding:'8px 12px', minHeight:44, textAlign:'left', borderRadius:8, background:i === highlight ? 'var(--fl-primary-soft)' : undefined}}>
                    <span>{c.name}</span>
                    <span className="xs muted block">{c.email || c.phone || c.contact}</span>
                  </button>
                ))}
              </div>}
            </div>
            <span role="status" className="small muted">
              {form.clientId ? sortedClients.find(c => c.id === form.clientId)?.name : `${matches.length} matching clients`}
            </span>
          </>
        )}
        <Field label="Opportunity name" hint="e.g. Lakeview residence — whole-home audio and network">
          {(p) => <Input {...p} value={form.name} maxLength={180} onChange={(e) => setForm({ ...form, name: e.target.value })} />}
        </Field>
        <div className="grid-2">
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
  const clientLocked = o.siteAddress !== undefined || o.stage === 'won' || quotes.some((q) => q.status === 'presented' || q.status === 'accepted');
  const [form, setForm] = useState({ name: o.name, clientId: o.clientId, targetDate: o.targetDate, notes: o.notes });
  const [error, setError] = useState<unknown>(null);
  // Revision reviewed in this editor; another tab's or an agent's change to this opportunity yields a conflict instead of an overwrite.
  const [baseRevision, setBaseRevision] = useState(ws.revision);
  const dirty = form.name !== o.name || form.clientId !== o.clientId || form.targetDate !== o.targetDate || form.notes !== o.notes;
  const closed = o.stage === 'won' || o.stage === 'lost';

  const save = async () => {
    setError(null);
    try {
      const res = await run(
        { type: 'opportunity.update', opportunityId: o.id, name: form.name, targetDate: form.targetDate, notes: form.notes, ...(form.clientId !== o.clientId ? { clientId: form.clientId } : {}) },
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
      pinnedHeader
      focusTitle
      title={o.name}
      description={<span className="row" style={{ gap: 8 }}><StageBadge stage={o.stage} /> {ws.clients.find((c) => c.id === o.clientId)?.name}</span>}
      footer={
        <>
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
          <Field label="Client" hint={o.siteAddress !== undefined ? o.siteAddress || 'Review site. No property confirmed.' : clientLocked ? 'The client is fixed after presentation or acceptance.' : undefined}>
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
          {o.siteAddress !== undefined && <VisitPanel opportunity={o} dirty={dirty || pending} onSaved={setBaseRevision} />}
          <div className="grid-2">
            <Field label="Target decision date">{(p) => <Input {...p} type="date" value={form.targetDate} onChange={(e) => setForm({ ...form, targetDate: e.target.value })} />}</Field>
          </div>
          <Field label="Notes">{(p) => <Textarea {...p} rows={4} value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} />}</Field>
          {o.stage !== 'won' && <div className="border-t pt-2">
          {!closed && (
            <Button variant="danger" onClick={() => setStage('lost')} disabled={pending}>
              Mark lost
            </Button>
          )}
          {o.stage === 'lost' && (
            <Button onClick={() => setStage('discovery')} disabled={pending}>
              Reopen
            </Button>
          )}
          </div>}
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
