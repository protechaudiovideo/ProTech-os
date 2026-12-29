import { normalizePhone } from '@shared/client-delivery';
import { formatPhone } from '@shared/phone';
import { SearchAddButton } from '@/components/ds/search-dock';
import { LayoutRow } from '@/components/ui/layout-stack';
import { Table } from '@/components/ui/table';
import { ProposalListOptions } from '../../components/DToolsSync';
import { ClientResult, ClientResults } from '@/components/ds/client-result';
import { scrollPageTop } from '@/lib/scroll-page';
import { post } from '@/lib/api';
import { PilotHeader, PilotUser } from '@/shell/PilotHeader';
import { Button as KitButton } from '@/components/ui/button';
import { DirectorySearch } from '../../components/DirectoryTools';
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuRadioGroup,
  DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { EditIcon } from '@/components/ds/edit-icon';
import { ChevronDown, ChevronRight, FileText, FolderKanban, LayoutGrid, List, Plus, Search, Target, Trash2, UserRound } from 'lucide-react';
import { useContext, useEffect, useMemo, useState, type DragEvent } from 'react';
import { Link, useNavigate, useOutletContext, useSearchParams } from 'react-router';
import { ACTIVE_STAGES, OPPORTUNITY_STAGES, STAGE_LABELS, type OpportunityStage } from '@shared/proposals/constants';
import { matchesOpportunity, opportunityRows, type OpportunityRow } from '@shared/proposals/opportunities';
import type { Opportunity, Project } from '@shared/proposals/schemas';
import { QuoteStatusBadge, StageBadge } from '../../components/StatusBadges';
import { ButtonLink, Banner, Button, ConfirmDialog, Dialog, EmptyState, Field, Input, IssueList, Money, TestBadge, Select, useToast } from '../../components/ui';
import { errorMessage } from '../../lib/api';
import { quoteTotal } from '../../lib/metrics';
import { useCommand, useRefreshWorkspace, useWs } from '../../lib/workspace';
import { BoardStageTabs } from '@/components/ds/board-stage-tabs';
import { VisitPanel, visitTitle } from './VisitPanel';
import './opportunities.css';

type View = 'board' | 'list';
type StageFilter = 'active' | 'on_hold' | 'won' | 'lost' | 'all';

const stageFilters: Record<StageFilter, string> = {
  active: 'Active', on_hold: 'On hold', won: 'Won', lost: 'Lost', all: 'All',
};

export default function Opportunities() {
  const ws = useWs();
  const rows = useMemo(() => opportunityRows(ws.opportunities, ws.clients, ws.quotes), [ws]);
  const projects = useMemo(() => new Map(ws.projects.map(p => [p.opportunityId, p])), [ws.projects]);
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const { openPalette } = useOutletContext<{ openPalette: () => void }>();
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
  const opened = rows.find(o => o.id === openId);
  const results = needle ? rows.filter(o => matchesOpportunity(o, needle)) : rows;
  const filtered = results.filter((o) => {
    if (filter === 'all') return true;
    if (filter === 'active') return (ACTIVE_STAGES as readonly string[]).includes(o.stage);
    return o.stage === filter;
  });
  const stagesShown: OpportunityStage[] = filter === 'active' ? [...ACTIVE_STAGES] : filter === 'all' ? [...OPPORTUNITY_STAGES] : [filter];
  const counts = (s: StageFilter) =>
    results.filter((o) => (s === 'all' ? true : s === 'active' ? (ACTIVE_STAGES as readonly string[]).includes(o.stage) : o.stage === s)).length;

  const closeDetail = () => {
    setOpenId(null);
    if (params.get('focus')) {
      params.delete('focus');
      setParams(params, { replace: true });
    }
  };

  return (
    <div className="stack-l opp-directory">
      <PilotHeader
        kind="opportunities"
        search={<DirectorySearch label="Search opportunities" value={q} setValue={setQ} />}
        action={
          <SearchAddButton label="New opportunity" onClick={() => setCreating(true)} />
        }
        filters={
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <KitButton variant="ghost" size="sm" tone="muted" inset="tight" className="gap-1" aria-label={`Stage filter: ${stageFilters[filter]}`}>
                <span className="opp-stage-name truncate">{stageFilters[filter]}</span> <ChevronDown aria-hidden />
              </KitButton>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuLabel>Stage filter</DropdownMenuLabel>
              <DropdownMenuRadioGroup value={filter} onValueChange={value => { setFilter(value as StageFilter); scrollPageTop(); }}>
                {(Object.keys(stageFilters) as StageFilter[]).map(id => (
                  <DropdownMenuRadioItem key={id} value={id}>
                    {stageFilters[id]} <span className="ml-auto pl-4 tabular-nums text-ink-muted">{counts(id)}</span>
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
            </DropdownMenuContent>
          </DropdownMenu>
        }
        more={
          <ProposalListOptions label="Opportunity options">
            <DropdownMenuLabel>View</DropdownMenuLabel>
            <DropdownMenuRadioGroup value={view} onValueChange={value => { setView(value as View); scrollPageTop(); }}>
              <DropdownMenuRadioItem value="board"><LayoutGrid aria-hidden /> Board</DropdownMenuRadioItem>
              <DropdownMenuRadioItem value="list"><List aria-hidden /> List</DropdownMenuRadioItem>
            </DropdownMenuRadioGroup>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={openPalette}><Search aria-hidden /> Search proposals</DropdownMenuItem>
            <DropdownMenuItem onSelect={() => navigate('/quotes?new=1')}><FileText aria-hidden /> New proposal</DropdownMenuItem>
            <DropdownMenuItem onSelect={() => navigate('/clients?new=1')}><UserRound aria-hidden /> New client</DropdownMenuItem>
          </ProposalListOptions>
        }
      />
      <span className="sr-only" role="status">{filtered.length} shown</span>
      {ws.sampleData && <TestBadge>Fictional sample data</TestBadge>}
      {ws.opportunities.length === 0 ? (
        <div className="card">
          <EmptyState
            icon={<Target size={22} />}
            title="No opportunities yet"
            action={
              !ws.clients.length && (
                <ButtonLink><Link to="/clients?new=1">
                  Add a client first
                </Link></ButtonLink>
              )
            }
          >
            Opportunities track a prospective job for an existing client from first call to a won project.
          </EmptyState>
        </div>
      ) : view === 'board' ? (
        <Board stages={stagesShown} search={needle} opportunities={filtered} projects={projects} onOpen={setOpenId} />
      ) : (
        <OppTable opportunities={filtered} projects={projects} onOpen={setOpenId} />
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
      {opened && <OpportunityDialog key={opened.id} opportunity={opened} project={projects.get(opened.id)} onClose={closeDetail} />}
    </div>
  );
}

type DirectoryProps = { opportunities: OpportunityRow[]; projects: Map<string, Project>; onOpen: (id: string) => void };

function Board({ stages, search, opportunities, projects, onOpen }: DirectoryProps & { stages: OpportunityStage[]; search: string }) {
  const { run } = useCommand();
  const toast = useToast();
  const [compact, setCompact] = useState(false);
  const [dragOver, setDragOver] = useState<OpportunityStage | null>(null);
  // Phones show one stage at a time (UI-035): the picked stage (first one with opportunities until you pick),
  // which follows an opportunity you move.
  const [pick, setPick] = useState<OpportunityStage | null>(null);
  useEffect(() => setPick(null), [search]);
  const picked = (pick && stages.includes(pick) ? pick : null) ?? stages.find((s) => opportunities.some((o) => o.stage === s)) ?? stages[0];

  const tabbed = compact && stages.length > 1;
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
      <BoardStageTabs<OpportunityStage>
        className="board-pick"
        onVisibilityChange={setCompact}
        layout={stages.length > ACTIVE_STAGES.length ? 'stacked-scroll' : 'stacked'}
        value={picked}
        onSelect={setPick}
        stages={stages.map(stage => ({
          value: stage,
          label: stage === 'new' ? 'New' : stage === 'proposal' ? 'Sent' : STAGE_LABELS[stage],
          accessibleLabel: stage === 'new' ? 'New opportunities' : STAGE_LABELS[stage],
          count: opportunities.filter(o => o.stage === stage).length,
          columnId: 'opportunity-stage-' + stage,
        }))}
      />
    )}
    <div className="board" style={{ gridTemplateColumns: `repeat(${stages.length}, minmax(158px, 1fr))` }}>
      {stages.map((s) => {
        const list = opportunities.filter((o) => o.stage === s);
        return (
          <section
            key={s}
            id={'opportunity-stage-' + s}
            role={tabbed ? 'tabpanel' : undefined}
            tabIndex={tabbed && !list.length ? 0 : undefined}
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
                <OppCard key={o.id} o={o} project={projects.get(o.id)} onOpen={onOpen} onMove={move} />
              ))}
            </div>
          </section>
        );
      })}
    </div>
    </>
  );
}

function VisitSummary({ opportunity: o }: { opportunity: Opportunity }) {
  if (o.siteAddress === undefined || o.stage === 'won' || o.stage === 'lost') return null;
  return <span className="xs muted block">
    {visitTitle({ result: o.visitResult ?? 'booked', visitOn: o.visitOn ?? null })}
    {!o.siteAddress && <strong> · Review site</strong>}
  </span>;
}

function OppCard({ o, project, onOpen, onMove }: { o: OpportunityRow; project?: Project; onOpen: (id: string) => void; onMove: (id: string, s: OpportunityStage) => void }) {
  const { versions } = o;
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
      <KitButton surface="item" type="button" className="opp-card-main" onClick={() => onOpen(o.id)}>
        <span className="opp-name">{o.clientName}</span>
        {o.jobName && <span className="xs muted opp-job">{o.jobName}</span>}
        <VisitSummary opportunity={o} />
        {(versions.length > 0 || project) && (
          <span className="row xs muted opp-linked" style={{ gap: 8, marginTop: 4 }}>
            {versions.length > 0 && (
              <span className="row" style={{ gap: 4 }}>
                <FileText size={12} aria-hidden /> {versions.length} version{versions.length === 1 ? '' : 's'}
              </span>
            )}
            {project && (
              <span className="row" style={{ gap: 4 }}>
                <FolderKanban size={12} aria-hidden /> {project.number}
              </span>
            )}
          </span>
        )}
      </KitButton>
      {movable && (
        <label className="opp-move">
          <span aria-hidden className="opp-stage-label">
            {o.stage === 'new' ? 'New' : o.stage === 'proposal' ? 'Sent' : STAGE_LABELS[o.stage]} <ChevronDown size={13} />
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

function OppTable({ opportunities, projects, onOpen }: DirectoryProps) {
  if (!opportunities.length) return <div className="card"><EmptyState title="No opportunities match" /></div>;
  return (
    <div className="card table-wrap">
      <Table layout="directory" density="compact" phoneCards className="opp-table">
        <thead>
          <tr>
            <th>Client</th>
            <th>Opportunity</th>
            <th>Stage</th>
            <th>Proposals</th>
          </tr>
        </thead>
        <tbody>
          {opportunities.map(o => {
            const project = projects.get(o.id);
            return (
              <tr key={o.id}>
                <td>
                  <KitButton surface="record" type="button" className="rowlink w-full" onClick={() => onOpen(o.id)}
                    aria-label={[o.clientName, o.jobName].filter(Boolean).join(' · ')}>
                    <span className="opp-name">{o.clientName}</span>
                  </KitButton>
                </td>
                <td className="text-small max-md:leading-4">
                  {o.jobName && <span className="opp-job">{o.jobName}</span>}
                  <VisitSummary opportunity={o} />
                </td>
                <td data-phone="end"><StageBadge stage={o.stage} /></td>
                <td className="text-small max-md:text-xs max-md:leading-4 [overflow-wrap:anywhere]" data-phone="end2">
                  {o.versions.length ? <span>{o.versions.length} version{o.versions.length === 1 ? '' : 's'}</span>
                    : <span className="muted max-md:hidden">None</span>}
                  {project && <> · <Link to={`/projects/${project.id}`}>{project.number}</Link></>}
                </td>
              </tr>
            );
          })}
        </tbody>
      </Table>
    </div>
  );
}

function CreateOpportunityDialog({ open, onOpenChange, onCreated }: { open: boolean; onOpenChange: (o: boolean) => void; onCreated: (id: string) => void }) {
  const ws = useWs();
  const { run, pending } = useCommand();
  const [form, setForm] = useState({ clientId: '', name: '' });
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
  const phone = /^[+\d().\s-]+$/.test(needle) ? normalizePhone(needle) : null;
  const matches = sortedClients.filter(c =>
    [c.name, c.email, c.contact, c.phone].some(value => value?.toLowerCase().includes(needle)) ||
    (phone && c.phone && normalizePhone(c.phone) === phone)
  );
  const selectedClient = sortedClients.find(c => c.id === form.clientId);
  const openClients = () => {
    // Choosing clears the filter. Resolve the current client in the reopened list
    // so pressing Enter again cannot silently replace it with the first match.
    if (!choosing) setHighlight(Math.max(0, matches.findIndex(c => c.id === form.clientId)));
    setChoosing(true);
  };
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
      const res = await run({ type: 'opportunity.create', clientId: form.clientId, name: form.name });
      setForm({ clientId: '', name: '' });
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
      onEscapeKeyDown={event => {
        if (choosing) {
          event.preventDefault();
          setChoosing(false);
        }
      }}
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
          <Banner kind="warn" action={<ButtonLink size="s"><Link to="/clients?new=1">Add client</Link></ButtonLink>}>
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
                  onFocus={e => { e.currentTarget.select(); openClients(); }}
                  onClick={openClients}
                  onChange={e => {
                    setSearch(e.target.value);
                    setForm({ ...form, clientId: '' });
                    setHighlight(0);
                    setChoosing(true);
                  }}
                  onKeyDown={e => {
                    if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
                      e.preventDefault();
                      if (!choosing) openClients();
                      else setHighlight(i => Math.max(0, Math.min(matches.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1))));
                    } else if (e.key === 'Enter' && choosing && !e.nativeEvent.isComposing) {
                      e.preventDefault();
                      const match = matches[highlight];
                      if (match) choose(match.id);
                    } else if (e.key === 'Tab') setChoosing(false);
                  }} />}
              </Field>
              {choosing && (
                <ClientResults fit="dialog" id="opp-clients" aria-label="Matching clients" role="listbox">
                  {matches.map((c, i) => (
                    <li key={c.id} role="presentation">
                      <ClientResult role="option" aria-selected={c.id === form.clientId}
                        displayName={c.name} detail={c.email || formatPhone(c.phone) || c.contact} highlighted={i === highlight}
                        id={'opp-client-' + i} tabIndex={-1} onMouseDown={e => e.preventDefault()} onClick={() => choose(c.id)} />
                    </li>
                  ))}
                </ClientResults>
              )}
            </div>
            <span role="status" className="small muted">
              {form.clientId ? sortedClients.find(c => c.id === form.clientId)?.name : matches.length === 1 ? '1 matching client' : `${matches.length} matching clients`}
            </span>
          </>
        )}
        <Field label="Opportunity name" hint="Use the job name, like Whole-home AV or Network installation.">
          {(p) => <Input {...p} value={form.name} maxLength={180} onChange={(e) => setForm({ ...form, name: e.target.value })} />}
        </Field>
      </div>
    </Dialog>
  );
}

type DeletePreview = {
  clientName: string;
  name: string;
  versions: number;
  imported: boolean;
  confirmation: string;
  deleted: boolean;
};

async function deleteOpportunity(opportunityId: string, expectedRev: number, confirmation?: string) {
  const { result } = await post<{ result: DeletePreview }>('/api/agent/tools/proposals_delete_opportunity', {
    opportunityId, expectedRev, confirmation,
  });
  return result;
}

function OpportunityDialog({ opportunity: o, project, onClose }: {
  opportunity: OpportunityRow; project?: Project; onClose: () => void;
}) {
  const ws = useWs();
  const navigate = useNavigate();
  const toast = useToast();
  const { run, pending: saving } = useCommand();
  const refresh = useRefreshWorkspace();
  const user = useContext(PilotUser);
  const [checking, setChecking] = useState(false);
  const [preview, setPreview] = useState<(DeletePreview & { expectedRev: number }) | null>(null);
  const pending = saving || checking;
  const { versions, client } = o;
  const canDelete = user?.isAdmin && user.kind !== 'device' && o.stage !== 'won' && !project &&
    !versions.some(q => q.status === 'accepted');
  const closed = o.stage === 'won' || o.stage === 'lost';
  const clientLocked = o.siteAddress !== undefined || o.stage === 'won' || versions.some(q => q.status === 'presented' || q.status === 'accepted');
  const [edit, setEdit] = useState<{ name: string; clientId: string; revision: number } | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [visitOpen, setVisitOpen] = useState(false);

  const save = async () => {
    if (!edit) return;
    setError(null);
    try {
      await run({
        type: 'opportunity.update', opportunityId: o.id, name: edit.name,
        ...(edit.clientId !== o.clientId ? { clientId: edit.clientId } : {}),
      }, { revision: edit.revision });
      setEdit(null);
      toast.show({ kind: 'success', message: 'Opportunity saved' });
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

  const previewDelete = async () => {
    setError(null);
    setChecking(true);
    try {
      const result = await deleteOpportunity(o.id, o.rev);
      if (!result.confirmation || result.deleted) throw new Error('Could not verify this opportunity. Refresh and try again.');
      setPreview({ ...result, expectedRev: o.rev });
    } catch (e) {
      setError(e);
    } finally {
      setChecking(false);
    }
  };

  if (preview && canDelete) {
    const job = preview.name === preview.clientName ? o.jobName : preview.name;
    return (
      <ConfirmDialog
        open danger
        title="Delete opportunity?"
        confirmLabel="Delete opportunity"
        onOpenChange={open => { if (!open) setPreview(null); }}
        body={<div className="stack [overflow-wrap:anywhere]">
          <strong>{preview.clientName}{job && <> · {job}</>}</strong>
          <p>This removes the opportunity{preview.versions > 0 && ` and ${preview.versions} proposal version${preview.versions === 1 ? '' : 's'}`} from ProTech OS. The client stays in your contacts.</p>
          {preview.imported && <p>D-Tools keeps the original. Sync won’t bring this opportunity back.</p>}
        </div>}
        onConfirm={async () => {
          const result = await deleteOpportunity(o.id, preview.expectedRev, preview.confirmation);
          if (!result.deleted) throw new Error('Opportunity was not deleted. Refresh and try again.');
          onClose();
          toast.show({ kind: 'success', message: 'Opportunity deleted' });
          await refresh();
        }}
      />
    );
  }

  return (
    <Dialog
      open
      onOpenChange={open => !open && onClose()}
      pinnedHeader
      focusTitle
      title={edit ? 'Edit opportunity' : o.clientName}
      description={edit ? undefined : <span className="flex flex-wrap items-center gap-x-2 gap-y-1 [overflow-wrap:anywhere]">
        {o.jobName && <span>{o.jobName}</span>}<StageBadge stage={o.stage} />
      </span>}
      footer={edit && <>
        <Button disabled={pending} onClick={() => { setEdit(null); setError(null); }}>Cancel</Button>
        <Button variant="primary" pending={pending} disabled={!edit.name.trim() || (edit.name === o.name && edit.clientId === o.clientId)} onClick={save}>
          Save changes
        </Button>
      </>}
    >
      <div className="stack opp-detail">
        {!!error && <Banner kind="danger">{errorMessage(error)}<IssueList error={error} /></Banner>}
        {edit ? (
          <>
            <Field label="Opportunity name">{p => <Input {...p} value={edit.name} maxLength={180}
              onChange={e => setEdit({ ...edit, name: e.target.value })} />}</Field>
            <Field label="Client" hint={clientLocked ? 'The client is fixed for this opportunity.' : undefined}>
              {p => <Select {...p} value={edit.clientId} disabled={clientLocked} onChange={e => setEdit({ ...edit, clientId: e.target.value })}>
                {ws.clients.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
              </Select>}
            </Field>
          </>
        ) : (
          <>
            <div className="row-between">
              {client?.customerId ? (
                <ButtonLink size="s"><a href={`/customers/${encodeURIComponent(client.customerId)}`}><UserRound aria-hidden /> View client</a></ButtonLink>
              ) : client ? (
                <ButtonLink size="s"><Link to={`/clients?focus=${encodeURIComponent(client.id)}`}><UserRound aria-hidden /> View client</Link></ButtonLink>
              ) : <span className="muted small">No linked client</span>}
              <LayoutRow space="tight" wrap={false}>
                <Button size="s" variant="ghost" icon={<EditIcon aria-hidden />} aria-label="Edit opportunity" disabled={pending}
                  onClick={() => { setError(null); setEdit({ name: o.name, clientId: o.clientId, revision: ws.revision }); }}>
                  Edit
                </Button>
                {canDelete && <Button size="s" variant="ghost" tone="destructive" inset="compact"
                  icon={<Trash2 aria-hidden />} aria-label="Delete opportunity" title="Delete opportunity"
                  pending={checking} disabled={pending} onClick={previewDelete}>
                  <span className="max-[375px]:hidden">Delete</span>
                </Button>}
              </LayoutRow>
            </div>
            <div className="row-between opp-proposals-head">
              <h3>Proposals</h3>
              {!closed && <Button variant="primary" size="s" icon={<Plus aria-hidden />} pending={saving} disabled={checking} onClick={newProposal}>New proposal</Button>}
            </div>
            {!versions.length ? <p className="small muted">No proposals yet.</p> : (
              <ul className="opp-versions">
                {versions.map(q => (
                  <li key={q.id}>
                    <Link to={`/quotes/${q.id}`}>
                      <span className="opp-quote-info">
                        <strong>{q.title}</strong>
                        <span className="muted">{q.number} · <Money cents={quoteTotal(q)} /></span>
                      </span>
                      <QuoteStatusBadge status={q.status} />
                      <strong className="num" aria-label={`Version ${q.version}`}>v{q.version}</strong>
                      <ChevronRight aria-hidden size={16} />
                    </Link>
                  </li>
                ))}
              </ul>
            )}
            {project && <Link to={`/projects/${project.id}`}>Open project {project.number}</Link>}
            {o.stage === 'lost' && <Button disabled={pending} onClick={async () => {
              setError(null);
              try { await run({ type: 'opportunity.stage', opportunityId: o.id, stage: 'discovery' }); }
              catch (e) { setError(e); }
            }}>Reopen opportunity</Button>}
            {o.siteAddress !== undefined && <>
              <Button size="s" variant="ghost" aria-expanded={visitOpen} onClick={() => setVisitOpen(open => !open)}
                icon={visitOpen ? <ChevronDown aria-hidden /> : <ChevronRight aria-hidden />}>
                Consultation
              </Button>
              {visitOpen && <>
                <span className="small">{o.siteAddress || 'Review site. No property confirmed.'}</span>
                <VisitPanel opportunity={o} dirty={pending} onSaved={() => setError(null)} />
              </>}
            </>}
          </>
        )}
      </div>
    </Dialog>
  );
}
