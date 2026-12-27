import { useIsPhone } from '@/components/ds/use-phone';
import { Table } from '@/components/ui/table';
import { PageTools } from '@/shell/PageTools';
import { DirectorySearch } from '../../components/DirectoryTools';
import { AlphabetIndex, compareNames } from '@/components/alphabet-index';
import { FolderKanban } from 'lucide-react';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { compareDateOnly, formatDateOnly } from '@shared/proposals/dates';
import { formatCents } from '@shared/proposals/money';
import { newestVersionFirst, opportunityRows } from '@shared/proposals/opportunities';
import type { DToolsProject } from '@shared/proposals/dtools-projects';
import { osFetch } from '../../lib/osApi';
import { ProjectHistory, HistoryStatus, historyPath, projectLabel } from './ProjectHistory';
import { ProjectStatusBadge } from '../../components/StatusBadges';
import { Button, ButtonLink, Badge, EmptyState, Money, PageHeader, Segmented } from '../../components/ui';
import { nextTask, projectProgress } from '../../lib/metrics';
import { indexWorkspace, useWs } from '../../lib/workspace';
import './projects.css';

type Filter = 'active' | 'planning' | 'in_progress' | 'complete' | 'all';

export default function Projects() {
  const phone = useIsPhone();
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
  const clientFor = (p: typeof projects[number]) => 'jobId' in p ? p.customer : idx.clients.get(p.clientId)?.name || p.accepted.client.name;
  const byOpportunity = new Map(opportunityRows(ws.opportunities, ws.clients, ws.quotes).map(o => [o.id, o.versions]));
  const versionsFor = (p: typeof projects[number]) => 'jobId' in p
    ? p.opportunityIds.flatMap(id => byOpportunity.get(id) ?? []).sort(newestVersionFirst)
    : byOpportunity.get(p.opportunityId) ?? [];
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
    .map(project => {
      const versions = versionsFor(project);
      return { project, versions, ...projectLabel(clientFor(project), project.name, versions) };
    })
    .filter(({ title, subtitle, project }) => !needle || [title, subtitle, project.name, project.number]
      .some(f => f.toLowerCase().includes(needle)))
    .sort((a, b) => compareNames(a.title, b.title) || compareNames(a.subtitle, b.subtitle));
  const count = (f: Filter) => projects.filter(p => matches(p, f)).length;
  const activeContracts = ws.projects.filter(p => matches(p, 'active'));
  const summary = imported.length
    ? `${count('active')} active · ${imported.length} from D-Tools`
    : `${activeContracts.length} active · ${formatCents(activeContracts.reduce((a, p) => a + p.contractCents, 0), { whole: true })} in active contracts`;

  return (
    <div className="stack-l">
      <PageTools search={<DirectorySearch label="Search projects" value={q} setValue={setQ} />} />
      <PageHeader
        title="Projects"
        sub={phone ? undefined : imported.length ? `${projects.length} projects · ${summary}` : summary}
      />
      <div className="row-between dir-controls">
        <Segmented<Filter>
          className="seg-bar project-filters"
          label="Project status"
          mobileSummary={<span>{summary}</span>}
          value={filter}
          onChange={setFilter}
          options={[
            { id: 'all', label: 'All', count: count('all') },
            { id: 'active', label: 'Active', count: count('active') },
            { id: 'planning', label: 'Planning', count: count('planning') },
            { id: 'in_progress', label: <span>
              <span className="max-[360px]:sr-only">In progress</span>
              <span aria-hidden className="min-[360px]:hidden">Ongoing</span>
            </span>, count: count('in_progress') },
            { id: 'complete', label: 'Complete', count: count('complete') },
          ]}
        />
      </div>
      {history.isLoading && <p className="muted" role="status">Loading project history…</p>}
      {history.isError && (
        <div role="alert" className="row">
          Couldn’t load D-Tools projects.
          <Button size="s" onClick={() => void history.refetch()}>Try again</Button>
        </div>
      )}
      {selected && (
        <ProjectHistory project={selected} quotes={versionsFor(selected)} onClose={() => {
          const next = new URLSearchParams(params);
          next.delete('history');
          setParams(next, { replace: true });
        }} />
      )}
      {projects.length === 0 ? history.isLoading || history.isError ? null : (
        <div className="card">
          <EmptyState icon={<FolderKanban size={22} />} title="No projects yet" action={<ButtonLink><Link to="/quotes?status=accepted">View accepted proposals</Link></ButtonLink>}>
            A project is created from an Accepted proposal with “Create project”, which also marks the opportunity Won.
          </EmptyState>
        </div>
      ) : list.length === 0 ? (
        <div className="card">
          <EmptyState title="No projects match" />
        </div>
      ) : (
        <AlphabetIndex names={list.map(p => p.title)}>
          <div className="card table-wrap project-list">
            <Table layout="directory" density="compact" phoneCards className="project-directory">
              <thead>
                <tr>
                  <th>Client / project</th>
                  <th className="project-wide">Number</th>
                  <th>Status</th>
                  <th>Proposals</th>
                  <th className="project-wide">{imported.length ? 'Details' : 'Next task'}</th>
                  <th className="r">{imported.length ? 'Value' : 'Contract'}</th>
                </tr>
              </thead>
              <tbody>
                {list.map(({ project: p, title, subtitle, versions }, i) => {
                  const historical = 'jobId' in p;
                  const next = new URLSearchParams(params);
                  if (historical) next.set('history', p.id);
                  const href = historical ? `?${next}` : `/projects/${p.id}`;
                  const amount = historical ? p.priceCents : p.contractCents;
                  const countLabel = versions.length ? `${versions.length} version${versions.length === 1 ? '' : 's'}` : '';
                  const nt = historical ? null : nextTask(p);
                  const prog = historical ? null : projectProgress(p);
                  const overdue = nt?.dueDate ? compareDateOnly(nt.dueDate, ws.today) < 0 : false;
                  return (
                    <tr key={historical ? `history-${p.id}` : p.id} data-alpha-index={i} data-testid={historical ? 'dtools-project-row' : undefined}>
                      <td className="project-identity">
                        <Link className="rowlink" to={href}>
                          <span>{title}</span>
                          {subtitle && <span className="small muted">{subtitle}</span>}
                          <span className="xs muted project-meta">
                            {[p.number, historical && 'D-Tools'].filter(Boolean).join(' · ')}
                            {countLabel && <span className="md:hidden">{(p.number || historical) && ' · '}{countLabel}</span>}
                          </span>
                        </Link>
                      </td>
                      <td className="small project-wide" data-phone="hide">
                        {p.number || '—'}
                        {historical && <div className="xs muted">D-Tools</div>}
                      </td>
                      <td data-phone="end2">
                        {historical ? <HistoryStatus status={p.status} /> : <ProjectStatusBadge status={p.status} />}
                      </td>
                      <td className="small whitespace-nowrap" data-phone="hide">
                        {countLabel ? <Link to={href}>{countLabel}</Link> : '—'}
                      </td>
                      <td className="small project-wide" data-phone="hide">
                        {historical ? (
                          p.published ? <Link to={historyPath(p)}>D-Tools record</Link>
                            : p.jobId ? <a href={`/projects/${encodeURIComponent(p.jobId)}`}>Open job</a>
                              : <Link to={href}>Project links</Link>
                        ) : (
                          <>
                            {nt ? <span>{nt.title} {nt.dueDate && <Badge plain tone={overdue ? 'danger' : 'neutral'}>{formatDateOnly(nt.dueDate)}</Badge>}</span>
                              : <span className="muted">No next task</span>}
                            {prog && prog.total > 0 && <div className="xs num muted">{prog.done}/{prog.total} tasks complete</div>}
                          </>
                        )}
                      </td>
                      <td className="r" data-phone="end">
                        {amount == null ? '—' : <Money cents={amount} />}
                        {!historical && p.contractCents !== p.baseContractCents && <div className="xs muted">base {formatCents(p.baseContractCents)}</div>}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </Table>
          </div>
        </AlphabetIndex>
      )}
    </div>
  );
}
