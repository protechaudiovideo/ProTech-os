import { AlphabetIndex, compareNames } from '@/components/alphabet-index';
import { FolderKanban, Search } from 'lucide-react';
import { useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { formatDateOnly } from '@shared/proposals/dates';
import { formatCents } from '@shared/proposals/money';
import { ProjectStatusBadge } from '../../components/StatusBadges';
import { Badge, EmptyState, Input, Money, PageHeader, Segmented } from '../../components/ui';
import { nextTask, projectProgress } from '../../lib/metrics';
import { indexWorkspace, useWs } from '../../lib/workspace';
import { compareDateOnly } from '@shared/proposals/dates';

type Filter = 'active' | 'planning' | 'in_progress' | 'complete' | 'all';

export default function Projects() {
  const ws = useWs();
  const idx = indexWorkspace(ws);
  const [params] = useSearchParams();
  const [filter, setFilter] = useState<Filter>(() => {
    const s = params.get('status');
    return s === 'planning' || s === 'in_progress' || s === 'complete' || s === 'all' ? s : 'active';
  });
  const [q, setQ] = useState('');
  const needle = q.trim().toLowerCase();
  const list = ws.projects
    .filter((p) => (filter === 'all' ? true : filter === 'active' ? p.status !== 'complete' : p.status === filter))
    .filter((p) => !needle || [p.name, p.number, idx.clients.get(p.clientId)?.name ?? ''].some((f) => f.toLowerCase().includes(needle)))
    .sort((a, b) => compareNames(a.name, b.name));
  const active = ws.projects.filter((p) => p.status !== 'complete');
  const count = (f: Filter) => ws.projects.filter((p) => (f === 'all' ? true : f === 'active' ? p.status !== 'complete' : p.status === f)).length;

  return (
    <div className="stack-l">
      <PageHeader
        title="Projects"
        sub={`${active.length} active · ${formatCents(active.reduce((a, p) => a + p.contractCents, 0), { whole: true })} in active contracts`}
      />
      <div className="row-between dir-controls">
        <Segmented<Filter>
          className="seg-bar"
          label="Project status"
          value={filter}
          onChange={setFilter}
          options={[
            { id: 'active', label: 'Active', count: count('active') },
            { id: 'planning', label: 'Planning', count: count('planning') },
            { id: 'in_progress', label: 'In progress', count: count('in_progress') },
            { id: 'complete', label: 'Complete', count: count('complete') },
            { id: 'all', label: 'All', count: count('all') },
          ]}
        />
        <div className="input-affix dir-search" style={{ minWidth: 240 }}>
          <Search size={15} className="affix" aria-hidden />
          <Input aria-label="Search projects" placeholder="Search name, number or client" value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
      </div>
      {ws.projects.length === 0 ? (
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
                <th className="r">Contract</th>
                <th style={{ minWidth: 150 }}>Tasks</th>
                <th>Next task</th>
              </tr>
            </thead>
            <tbody>
              {list.map((p, i) => {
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
