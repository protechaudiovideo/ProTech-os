import { AlphabetIndex, compareNames } from '@/components/alphabet-index';
import { FolderKanban, Search } from 'lucide-react';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { formatDateOnly } from '@shared/proposals/dates';
import { formatCents } from '@shared/proposals/money';
import type { DToolsProject } from '@shared/proposals/dtools-projects';
import { osFetch } from '../../lib/osApi';
import { ProjectHistory, HistoryRow } from './ProjectHistory';
import { ProjectStatusBadge } from '../../components/StatusBadges';
import { Badge, EmptyState, Input, Money, PageHeader, Segmented } from '../../components/ui';
import { nextTask, projectProgress } from '../../lib/metrics';
import { indexWorkspace, useWs } from '../../lib/workspace';
import { compareDateOnly } from '@shared/proposals/dates';

type Filter = 'active' | 'planning' | 'in_progress' | 'complete' | 'all';

export default function Projects() {
  const ws = useWs();
  const idx = indexWorkspace(ws);
  const [params, setParams] = useSearchParams();
  const history = useQuery({
    queryKey: ['os-dtools-projects', ws.revision],
    queryFn: () => osFetch<DToolsProject[]>('/dtools-projects'),
    gcTime: 0,
  });
  const imported = history.data ?? [];
  const selected = imported.find(p => p.id === params.get('history'));
  const projects = [...ws.projects, ...imported];
  const quotesFor = (project: DToolsProject) => ws.quotes.filter(q => project.opportunityIds.includes(q.opportunityId))
    .sort((a, b) => b.version - a.version);
  const matches = (p: typeof projects[number], f: Filter) =>
    f === 'all' || (f === 'active' ? p.status === 'planning' || p.status === 'in_progress' : p.status === f);
  const [filter, setFilter] = useState<Filter>(() => {
    const s = params.get('status');
    return s === 'planning' || s === 'in_progress' || s === 'complete' || s === 'active' ? s : 'all';
  });
  const [q, setQ] = useState('');
  const needle = q.trim().toLowerCase();
  const list = projects
    .filter(p => matches(p, filter))
    .filter(p => !needle || [p.name, p.number, 'jobId' in p ? p.customer : idx.clients.get(p.clientId)?.name]
      .some(f => f?.toLowerCase().includes(needle)))
    .sort((a, b) => compareNames(a.name, b.name));
  const count = (f: Filter) => projects.filter(p => matches(p, f)).length;
  const activeContracts = ws.projects.filter(p => matches(p, 'active'));

  return (
    <div className="stack-l">
      <PageHeader
        title="Projects"
        sub={imported.length
          ? `${projects.length} projects · ${count('active')} active · ${imported.length} from D-Tools`
          : `${activeContracts.length} active · ${formatCents(activeContracts.reduce((a, p) => a + p.contractCents, 0), { whole: true })} in active contracts`}
      />
      <div className="row-between dir-controls">
        <Segmented<Filter>
          className="seg-bar max-sm:[&_button]:px-1.5!"
          label="Project status"
          value={filter}
          onChange={setFilter}
          options={[
            { id: 'all', label: 'All', count: count('all') },
            { id: 'active', label: 'Active', count: count('active') },
            { id: 'planning', label: 'Planning', count: count('planning') },
            { id: 'in_progress', label: 'In progress', count: count('in_progress') },
            { id: 'complete', label: 'Complete', count: count('complete') },
          ]}
        />
        <div className="input-affix dir-search" style={{ minWidth: 240 }}>
          <Search size={15} className="affix" aria-hidden />
          <Input aria-label="Search projects" placeholder="Name, number or client" value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
      </div>
      {history.isLoading && <p className="muted" role="status">Loading project history…</p>}
      {history.isError && (
        <div role="alert" className="row">
          Couldn’t load D-Tools projects.
          <button className="btn btn-s" onClick={() => void history.refetch()}>Try again</button>
        </div>
      )}
      {selected && (
        <ProjectHistory project={selected} quotes={quotesFor(selected)} onClose={() => {
          const next = new URLSearchParams(params);
          next.delete('history');
          setParams(next, { replace: true });
        }} />
      )}
      {projects.length === 0 ? history.isLoading || history.isError ? null : (
        <div className="card">
          <EmptyState icon={<FolderKanban size={22} />} title="No projects yet" action={<Link className="btn" to="/quotes?status=accepted">View accepted proposals</Link>}>
            A project is created from an Accepted proposal with “Create project”, which also marks the opportunity Won.
          </EmptyState>
        </div>
      ) : list.length === 0 ? (
        <div className="card">
          <EmptyState title="No projects match" />
        </div>
      ) : (
        <AlphabetIndex names={list.map(p => p.name)}>
        <div className="card table-wrap">
          <table className="table" data-phone-cards>
            <thead>
              <tr>
                <th>Project</th>
                <th>Client</th>
                <th>Status</th>
                <th className="r">{imported.length ? 'Value' : 'Contract'}</th>
                <th style={{ minWidth: 150 }}>{imported.length ? ws.projects.length ? 'Tasks / proposals' : 'Proposals' : 'Tasks'}</th>
                <th>{imported.length ? 'Details' : 'Next task'}</th>
              </tr>
            </thead>
            <tbody>
              {list.map((p, i) => {
                if ('jobId' in p) {
                  const next = new URLSearchParams(params);
                  next.set('history', p.id);
                  return <HistoryRow key={`history-${p.id}`} project={p} quoteCount={quotesFor(p).length} index={i} href={`?${next}`} />;
                }
                const prog = projectProgress(p);
                const nt = nextTask(p);
                const overdue = nt?.dueDate ? compareDateOnly(nt.dueDate, ws.today) < 0 : false;
                return (
                  <tr key={p.id} data-alpha-index={i}>
                    <td>
                      <Link className="rowlink" to={`/projects/${p.id}`}>
                        {p.name}
                      </Link>
                      <div className="xs muted truncate" style={{ maxWidth: 260 }}>
                        {p.number}
                      </div>
                    </td>
                    <td className="small">{idx.clients.get(p.clientId)?.name}</td>
                    <td data-phone="end2">
                      <ProjectStatusBadge status={p.status} />
                    </td>
                    <td className="r" data-phone="end">
                      <Money cents={p.contractCents} />
                      {p.contractCents !== p.baseContractCents && <div className="xs muted">base {formatCents(p.baseContractCents)}</div>}
                    </td>
                    <td data-phone="hide">
                      <div className="row" style={{ gap: 8, flexWrap: 'nowrap' }}>
                        <div className="progress grow" aria-hidden>
                          <span style={{ width: `${prog.percent}%` }} />
                        </div>
                        <span className="xs num muted" aria-label={`${prog.done} of ${prog.total} tasks complete`}>
                          {prog.done}/{prog.total}
                        </span>
                      </div>
                    </td>
                    <td className="small" data-phone="meta">
                      {nt ? (
                        <span>
                          {nt.title}{' '}
                          {nt.dueDate ? <Badge plain tone={overdue ? 'danger' : 'neutral'}>{formatDateOnly(nt.dueDate)}</Badge> : <span className="xs muted">(no date)</span>}
                        </span>
                      ) : (
                        <span className="muted">No next task</span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        </AlphabetIndex>
      )}
    </div>
  );
}
