import JobConnect from '@/connect/JobConnect';
import { LayoutRow } from '@/components/ui/layout-stack';
import { BenchTests } from '@/pages/proposals/pages/engineering/BenchTests';
import { AskEngineering } from '@/components/engineering/AskEngineering';
// The job hub (plan 5.1, SPN-012): the CRM project is the job, and this page shows everything
// attached to it: Overview, Equipment (the Projects materials list), Time (Timeclock), Packages (ProTrack)
// and Documents (Sign and intakes), with links into each module. The URL stays /projects/:id.
// The job lifecycle (plan 5.3, 5.5, 5.6; LIF-xxx) adds the stage bar, schedule, client messages and the
// Readiness, Change orders, Daily reports and Logins tabs (job-lifecycle.tsx).
import { LoadError } from '@/components/load-error';
import { lazy, Suspense, useState } from 'react';
import { Link, useLocation, useSearch } from 'wouter';
import { useQuery } from '@tanstack/react-query';
import { CheckCircle2, CircleAlert, ClipboardList, DraftingCompass, ExternalLink, Server, Speaker, Ticket } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { useAuth } from '@/hooks/use-auth';
import { ApiError, post } from '@/lib/api';
import { useToast } from '@/hooks/use-toast';
import { JOB_LINK_LABELS, type JobLinkModule } from '@shared/job-links';
import { NotFoundPage, PageHeader } from '../main';
import { StatusBadge } from '@/components/ds';
import { actionRow, FactRow, Group } from '../grouped';
import { ExtraActions, HubSections, canManage, useCrmLevel, CrmNav, day, money, type Project } from './common';
import { ProjectStatus } from './customers';
import { CloseoutTab, InvoicesTab, LaborTab } from './job-money';
import { useJobPhotoScope } from '../photos/JobPhotoScope';
import { JobPhotosTab } from '../photos/tabs';
import { CameraButton, usePhotoAccess } from '../photos/components';
import { ChangeOrdersTab, CommsCard, DailyReportsTab, errorText, LoginsTab, ReadinessTab, ScheduleCard, StageBar, useLifecycle, type LifecycleView } from './job-lifecycle';

// Files (docs/features/files.md): loaded when the tab is opened.
const JobKickoff = lazy(() => import('./job-kickoff'));
const FilesTab = lazy(() => import('@/pages/drive/FilesTab'));

import type { ImportedHistory } from '@shared/job-links';

interface Summary {
  history?: ImportedHistory | null;
  fieldHistory?: Array<{ id: string; name: string }>;
  id: string; name: string; number: string | null; status: string; projectManager: string | null;
  stage: { label: string | null };
  customer: { id: string; name: string; email: string | null; phone: string | null } | null;
  address: string | null;
  equipment: { reconciled: boolean | null; needsReview: number };
  links: Record<JobLinkModule, Array<{ id: string; name: string }>>;
  /** Plan 5.9: where the job's proposal comes from ('dtools' = imported history; not shown since D-51). */
  source?: 'protech_os' | 'dtools' | null;
  counts: Record<string, number | null>;
}
interface EquipmentLine {
  id: string; projectId: string; system: string | null; location: string | null; itemName: string | null; brand: string | null; modelPartSku: string | null;
  qtyRequired: number | null; qtyOrdered: number | null; qtyStaged: number | null; qtyInstalled: number | null; statusLabel: string; staged: string | null; installed: string | null;
}
interface TimeEntry { id: string; worker: string | null; clockIn: string; clockOut: string | null; hours: number | null; locationType: string }
interface PackageRow { linked?: boolean; poNumber?: string | null; id: string; trackingNumber: string; carrier: string; name: string | null; status: string; estimatedDelivery: string | null; actualDelivery: string | null; deliveryLocation: string | null; items: string[] }
interface Documents {
  intakeReview?: Array<{ id: string; name: string; state: 'previous' | 'review' | 'unresolved'; updatedAt: string }>;
  sign: Array<{ id: string; title: string; status: string; updatedAt: string }> | null; intakes: Array<{ id: string; name: string; updatedAt: string }> | null }

type Tab = 'overview' | 'proposals' | 'photos' | 'kickoff' | 'readiness' | 'equipment' | 'change-orders' | 'reports' | 'logins' | 'time' | 'packages' | 'documents' | 'files' | 'invoices' | 'labor' | 'closeout';
const TABS: Tab[] = ['overview', 'proposals', 'photos', 'kickoff', 'readiness', 'equipment', 'change-orders', 'reports', 'logins', 'time', 'packages', 'documents', 'files', 'invoices', 'labor', 'closeout'];

/** Where each module's record opens. */
export function moduleHref(m: JobLinkModule, id: string) {
  switch (m) {
    case 'projects': return `/jobs/projects/${id}`;
    case 'timeclock': return `/timeclock/admin/projects?projectId=${encodeURIComponent(id)}`;
    case 'proposals': return `/proposals/projects/${id}`;
    // Saved designs open in the "Speaker & amp calculator" (plan 5.11, DES-006).
    case 'origin': return `/calculator/origin/project-builder?design=${encodeURIComponent(id)}`;
    case 'kgear': return `/calculator/kgear?design=${encodeURIComponent(id)}`;
  }
}

const has = (access: Record<string, string> | undefined, m: string) => (access?.[m] ?? 'none') !== 'none';

export function JobHubPage({ id }: { id: string }) {
  const { user } = useAuth();
  const access = user?.access as Record<string, string> | undefined;
  const { data: p, error, isLoading, refetch } = useQuery<Project>({ queryKey: [`/api/crm/projects/${id}`] });
  const { data: s, error: summaryError, refetch: retrySummary } = useQuery<Summary>({ queryKey: [`/api/jobs/${id}/summary`] });
  const { data: life } = useLifecycle(id);
  // Photos (docs/features/photos.md): a Photos tab and a camera button in the header.
  const photoAccess = usePhotoAccess();
  const photoScope = useJobPhotoScope(id, p?.customerId ?? null, photoAccess.see);
  const photoBadge = photoScope.wide ? photoScope.clientCount : photoScope.jobCount;
  // ?tab=change-orders etc. (notifications link straight to a tab).
  const requestedTab = new URLSearchParams(useSearch()).get('tab') as Tab | null;
  function setTab(next: Tab) {
    const url = new URL(window.location.href);
    if (next !== 'kickoff') url.searchParams.delete('section');
    url.searchParams.set('tab', next);
    navigate(url.pathname + url.search + url.hash, { replace: true });
  }
  const [, navigate] = useLocation();
  const { toast } = useToast();
  if (error instanceof ApiError && error.status === 404) return <NotFoundPage />;
  if (error) return <><CrmNav top /><LoadError label="this project" error={error} retry={() => void refetch()} /></>;
  if (isLoading || !p) return <div className="mx-auto max-w-6xl text-sm text-muted-foreground">Loading…</div>;
  const tabs: Array<{ key: Tab; label: string; count?: number | null; show: boolean }> = [
    { key: 'overview', label: 'Overview', show: true },
    { key: 'proposals', label: 'Proposals', count: s?.counts.proposals, show: has(access, 'proposals') },
    { key: 'photos', label: 'Photos', count: photoBadge, show: photoAccess.see },
    { key: 'kickoff', label: 'Kickoff', show: !!life?.versionedKickoff && !!(life.permissions.canSeeKickoff || life.permissions.assignedKickoff) },
    { key: 'readiness', label: 'Readiness', show: !!life && (life.permissions.field || life.permissions.runsJobs) },
    { key: 'equipment', label: 'Equipment', count: s?.counts.equipmentLines, show: has(access, 'projects') },
    { key: 'change-orders', label: 'Change orders', count: s?.history?.changes.length ? null : s?.counts.changeOrderLines, show: !!life && (life.permissions.field || life.permissions.runsJobs || life.permissions.money) },
    { key: 'reports', label: 'Daily reports', count: s?.counts.dailyReports, show: !!life && (life.permissions.field || life.permissions.runsJobs) },
    { key: 'logins', label: 'Logins', count: s?.counts.logins, show: !!life && (life.permissions.field || life.permissions.runsJobs) },
    { key: 'time', label: 'Time', count: s?.counts.timeEntries, show: has(access, 'timeclock') },
    { key: 'packages', label: 'Packages', count: s?.counts.packages, show: has(access, 'protrack') },
    // Money and closeout (docs/features/money-service.md): invoices for the office only (admins, Account Balances;
    // never project managers or technicians, D-39); labor hours for project managers and the office; closeout for the team.
    { key: 'invoices', label: 'Invoices', count: s?.counts.invoiceMilestones || null, show: !!user && (user.isAdmin || has(access, 'balances')) },
    { key: 'labor', label: 'Labor', show: !!life && (life.permissions.runsJobs || !!user?.isAdmin || has(access, 'balances')) },
    { key: 'closeout', label: 'Closeout', show: !!life && (life.permissions.field || life.permissions.runsJobs) },
    { key: 'documents', label: 'Documents', count: s ? (s.counts.signDocuments ?? 0) + (s.counts.intakes ?? 0) : undefined, show: has(access, 'sign') || has(access, 'intake') },
    // Files (docs/features/files.md): the job's folder, the same browser as the Files module.
    { key: 'files', label: 'Files', show: has(access, 'drive') },
  ];
  const tab = requestedTab && TABS.includes(requestedTab) && tabs.some(t => t.key === requestedTab && t.show) ? requestedTab : 'overview';
  const seesMoney = !!user?.isAdmin || has(access, 'proposals');
  const startIntake = async () => {
    try {
      const r = await post<{ url: string }>(`/api/lifecycle/jobs/${id}/intake`);
      navigate(r.url);
    } catch (err) { toast({ title: 'Could not start the intake', description: errorText(err), variant: 'destructive' }); }
  };
  return (
    <div className="mx-auto max-w-6xl">
      <PageHeader
        actions={user && <JobConnect jobId={id} userId={user.id} kickoff={tab === 'kickoff'} />}
        className="mb-3"
        title={p.customerId && p.customerName
          ? <Link href={`/customers/${p.customerId}`} className="relative z-10 hover:underline" data-testid="link-job-client">{p.customerName}</Link>
          : p.customerName || p.name}
        description={<>
          {p.customerName && <span data-testid="job-display-name">{p.displayProjectName || p.name}</span>}
          {[p.dtoolsStageGroup, p.dtoolsStage].filter(Boolean).map((stage, index) =>
            <span key={index}>{p.customerName || index ? ' · ' : ''}{stage}</span>)}
        </>}
      />
      <div className={actionRow} data-glass-off="">
        {/* D-51: only ProTech OS jobs are badged; jobs imported from D-Tools carry no D-Tools badge any more. */}
        {s?.source === 'protech_os' && (
          <StatusBadge tone="info" dot={false} testId="badge-job-source">Created in ProTech OS</StatusBadge>
        )}
        <AskEngineering jobId={id} />
        {photoAccess.take && <CameraButton target={{ jobId: id, customerId: p.customerId ?? null, label: p.name }} onAdded={() => setTab('photos')} />}
        <ExtraActions>
        {has(access, 'rackbuilder') && (
          <Button variant="outline" asChild><Link href={`/rack-builder/jobs/${id}`} data-testid="link-design-racks"><Server /> Design racks{s?.counts.racks ? ` (${s.counts.racks})` : ''}</Link></Button>
        )}
        {/* The job's floor-plan design plans (Layout, D-49). */}
        {has(access, 'layout') && (
          <Button variant="outline" asChild><Link href={`/layout/jobs/${id}`} data-testid="link-design-layout"><DraftingCompass /> Floor plans</Link></Button>
        )}
        {/* A new speaker design saved to this job (plan 5.11, DES-006). */}
        {(['origin', 'kgear'] as const).some((m) => ['edit', 'manage'].includes(access?.[m] ?? 'none')) && (
          <Button variant="outline" asChild><Link href={`/calculator?job=${id}`} data-testid="link-design-speakers"><Speaker /> Design speakers</Link></Button>
        )}
        {['edit', 'manage'].includes(access?.parkingtickets ?? 'none') && (
          <Button variant="outline" asChild><Link href={`/parking-tickets/new?jobId=${id}`} data-testid="link-job-parking-ticket"><Ticket /> Parking ticket</Link></Button>
        )}
        {life?.permissions.intake && <Button variant="outline" onClick={startIntake} data-testid="button-start-intake"><ClipboardList /> Start site intake</Button>}
        </ExtraActions>
      </div>
      <CrmNav />
      {life && tab !== 'kickoff' && <StageBar jobId={id} view={life} />}
      <HubSections<Tab> label="Job sections" current={tab} tabs={tabs} choose={setTab} prefix="tab-job-" />
      {summaryError && <LoadError label="job links" error={summaryError} retry={() => void retrySummary()} />}
      {tab === 'proposals' && has(access, 'proposals') && s && <ProposalLinks summary={s} />}
      {(tab === 'overview' || tab === 'readiness') && <BenchTests jobId={id} />}
      {tab === 'overview' && <Overview p={p} s={s} seesMoney={seesMoney} access={access} life={life} />}
      {tab === 'photos' && <JobPhotosTab key={id} scope={photoScope} jobId={id} jobName={p.displayProjectName || p.name} customerId={p.customerId ?? null} />}
      {tab === 'kickoff' && life && ((life.permissions.canSeeKickoff || life.permissions.assignedKickoff) && life.versionedKickoff
        ? <Suspense fallback={<p className="text-sm text-ink-muted">Loading kickoff…</p>}><JobKickoff jobId={id} assignedOnly={!life.permissions.canSeeKickoff} /></Suspense>
        : <p role="status" className="text-sm text-ink-muted">No kickoff package is available to you for this job.</p>)}
      {tab === 'readiness' && life && <ReadinessTab jobId={id} view={life} onKickoff={() => setTab('kickoff')} />}
      {tab === 'equipment' && <>
        {s?.history?.materials.map(list => (
          <div key={list.id} className="mb-3 text-sm">
            <Link href={moduleHref('projects', list.id)} className="font-medium text-primary hover:underline">Review {list.name} · {list.status}</Link>
            <span className="text-ink-muted"> · Same source ID. Confirm the job link on the materials list.</span>
          </div>
        ))}
        <EquipmentTab id={id} fieldHistory={s?.fieldHistory} />
      </>}
      {tab === 'change-orders' && <>
        {s?.history?.href && <ChangeHistory history={s.history} />}
        <ChangeOrdersTab jobId={id} />
      </>}
      {tab === 'reports' && life && <DailyReportsTab jobId={id} view={life} />}
      {tab === 'logins' && <LoginsTab jobId={id} />}
      {tab === 'time' && <TimeTab id={id} manage={access?.timeclock === 'manage'} />}
      {tab === 'packages' && <PackagesTab id={id} />}
      {tab === 'documents' && <DocumentsTab id={id} />}
      {tab === 'files' && <Suspense fallback={<p className="text-sm text-muted-foreground">Loading…</p>}><FilesTab at={`job:${id}`} /></Suspense>}
      {tab === 'invoices' && <InvoicesTab jobId={id} />}
      {tab === 'labor' && <LaborTab jobId={id} />}
      {tab === 'closeout' && <CloseoutTab jobId={id} />}
    </div>
  );
}

function ProposalLinks({ summary }: { summary: Summary }) {
  const history = summary.history;
  const projects = summary.links.proposals;
  return (
    <Group title="Proposals">
      <div className="divide-y divide-line px-3 text-sm" data-testid="job-proposals">
        {history?.quotes.map(q => (
          <Link key={q.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-primary hover:underline" href={q.href}>
            <span>{q.number || 'Archived proposal'}{q.version && ` · v${q.version}`}</span>
            <span className="capitalize text-ink-muted">{q.status}</span>
          </Link>
        ))}
        {projects.map(r => <Link key={r.id} href={moduleHref('proposals', r.id)} className="block py-2 text-primary hover:underline">{r.name}</Link>)}
        {history?.href && <Link className="block py-2 text-primary hover:underline" href={history.href}>View source project and revision history</Link>}
        {!!history?.needsReview && <p className="py-2 text-warn">Verify the original document and version before relying on this history.</p>}
        {!projects.length && !history?.quotes.some(q => q.status === 'accepted') && (
          <p className="py-2 text-ink-muted">No accepted proposal is linked here. Check the signed original before ordering.</p>
        )}
      </div>
    </Group>
  );
}

function ChangeHistory({ history }: { history: ImportedHistory }) {
  return (
    <Group title="D-Tools change history" className="mb-3">
      <div className="divide-y divide-line px-3 text-sm" data-testid="job-change-history">
        {history.changes.map(c => (
          <Link key={c.id} href={c.href} className="flex flex-wrap items-center justify-between gap-2 py-2 hover:underline">
            <span className="min-w-0 break-words text-primary">{[c.number,c.title].filter(Boolean).join(' · ') || 'Change order'}</span>
            <span className="text-ink-muted">{c.internal === true ? 'Internal' : c.internal === false ? 'Client' : 'Type unverified'} · {c.status}</span>
          </Link>
        ))}
        <Link className="block py-2 text-primary hover:underline" href={history.href!}>
          {history.changes.length ? 'Verify signed scope in project history' : 'Check the original project for changes outside ProTech OS'}
        </Link>
      </div>
    </Group>
  );
}

function Overview({ p, s, seesMoney, access, life }: { p: Project; s?: Summary; seesMoney: boolean; access?: Record<string, string>; life?: LifecycleView }) {
  const rows: Array<[string, React.ReactNode]> = [
    ['Customer', p.customerId ? <Link href={`/customers/${p.customerId}`} className="hover:underline touch:inline-flex touch:items-center" data-testid="link-job-customer">{p.customerName}</Link> : '—'],
    ...(p.siteAddress || s?.address ? [['Address', p.siteAddress || s?.address] as [string, React.ReactNode]] : []),
    ...(p.number ? [['Project number', p.number] as [string, React.ReactNode]] : []),
    ...(s?.history?.href && has(access, 'proposals') ? [['Proposals',
      <Link href={`/projects/${p.id}?tab=proposals`} className="text-primary hover:underline">
        {s.history.quotes.find(q => q.status === 'accepted')?.number || 'View history'} · {s.history.quotes.length} archived
      </Link>] as [string, React.ReactNode]] : []),
    ...(s?.history?.invoices?.needsReconciliation ? [['Invoices',
      <Link href={`/projects/${p.id}?tab=invoices`} className="text-primary hover:underline">Review history · {s.history.invoices.unmatched} unmatched</Link>
    ] as [string, React.ReactNode]] : []),
    ['Status', <ProjectStatus status={p.status} />],
    ['Stage', [p.dtoolsStageGroup, p.dtoolsStage].filter(Boolean).join(' · ') || '—'],
    ...(seesMoney ? [['Price', money(p.priceCents)] as [string, React.ReactNode]] : []),
    ['Project manager', p.projectManager ?? '—'],
    ['Created', day(p.dtoolsCreatedAt ?? p.createdAt)],
    ['Completed', day(p.completedAt)],
  ];
  const linked = s ? (Object.keys(s.links) as JobLinkModule[]).filter((m) => s.links[m].length && has(access, m)) : [];
  return (
    <div className="grid grid-cols-1 gap-5 lg:grid-cols-3 lg:items-start">
      <Group className="lg:col-span-2" title="Job">
        <dl className="divide-y divide-line">
          {rows.map(([k, v]) => <FactRow key={k} label={k}>{v}</FactRow>)}
        </dl>
      </Group>
      <div className="space-y-5">
        {life && <ScheduleCard jobId={p.id} view={life} />}
        {life?.permissions.runsJobs && <CommsCard jobId={p.id} />}
        <Card density="compact">
          <CardHeader className="pb-3"><CardTitle>Attached to this job</CardTitle></CardHeader>
          <CardContent className="space-y-3 text-sm" data-testid="list-job-links">
            {s?.history?.href && <Link className="block text-primary hover:underline" href={s.history.href}>Original project and documents</Link>}
            {!!s?.history?.materials.length && <Link className="block text-primary hover:underline" href={`/projects/${p.id}?tab=equipment`}>Review materials link</Link>}
            {s && linked.length === 0 && !s.history?.href && !s.history?.materials.length && <p className="text-muted-foreground">Nothing yet. Link a materials list, Timeclock project, proposal or design from its page.</p>}
            {linked.map((m) => (
              <div key={m}>
                <div className="text-xs text-muted-foreground">{JOB_LINK_LABELS[m].module}</div>
                {s!.links[m].map((r) => (
                  <Link key={r.id} href={m === 'timeclock' && access?.timeclock !== 'manage' ? `/projects/${p.id}?tab=time` : moduleHref(m, r.id)} className="flex items-center gap-1 font-medium hover:underline" data-testid={`link-module-${m}-${r.id}`}>
                    <span className="truncate">{r.name}</span><ExternalLink className="size-3 shrink-0 text-muted-foreground" />
                  </Link>
                ))}
              </div>
            ))}
          </CardContent>
        </Card>
        {s && (
          <Group title="At a glance">
            <div className="grid grid-cols-4 gap-x-2 gap-y-3 px-3 py-3">
              {[
                ['Equipment lines', s.counts.equipmentLines], ['Racks', s.counts.racks], ['Time entries', s.counts.timeEntries], ['Packages', s.counts.packages],
                ['Sign documents', s.counts.signDocuments], ['Intakes', s.counts.intakes], ['Proposals', s.counts.proposals], ['Designs', s.counts.designs],
              ].map(([k, v]) => (
                <div key={k as string} className="min-w-0">
                  <div className="text-[15px] font-semibold leading-5 tabular-nums text-ink" data-testid={`count-${String(k).toLowerCase().replace(/\s+/g, '-')}`}>{v ?? '—'}</div>
                  <div className="text-[11px] leading-[14px] text-ink-muted">{k}</div>
                </div>
              ))}
            </div>
          </Group>
        )}
      </div>
    </div>
  );
}

const qty = (v: number | null | undefined) => (v == null ? '—' : String(v));

/**
 * "Needed" on a job line (PUR-006): anyone with Projects edit, technicians included, flags an item to buy. It waits on
 * Purchasing → To order for Mike or Ben (technicians have no purchasing, D-39). No prices are shown or sent.
 */
function FlagNeeded({ itemId, name }: { itemId: string; name: string }) {
  const { toast } = useToast();
  const [busy, setBusy] = useState(false);
  return (
    <Button
      type="button" size="sm" variant="link" disabled={busy} inset="flush" data-testid={`button-flag-needed-${itemId}`}
      aria-label={`Flag ${name} as needed`}
      onClick={async () => {
        setBusy(true);
        try {
          const out = await post<{ message: string }>('/api/purchasing/needed', { projectItemId: itemId });
          toast({ title: out.message });
        } catch (err) {
          toast({ title: 'Not flagged', description: err instanceof ApiError ? err.message : 'Something went wrong.', variant: 'destructive' });
        } finally {
          setBusy(false);
        }
      }}
    >
      Flag as needed
    </Button>
  );
}

function EquipmentTab({ id, fieldHistory = [] }: { id: string; fieldHistory?: Summary['fieldHistory'] }) {
  const { user } = useAuth();
  const manageLinks = canManage(useCrmLevel());
  const canFlag = ['edit', 'manage'].includes(String(user?.access.projects ?? 'none'));
  const { data, isLoading, error, refetch } = useQuery<{ projects: Array<{ id: string; name: string }>; items: EquipmentLine[] }>({ queryKey: [`/api/jobs/${id}/equipment`] });
  if (error) return <LoadError label="equipment" error={error} retry={() => void refetch()} />;
  if (isLoading || !data) return <p className="text-sm text-muted-foreground">Loading…</p>;
  if (!data.projects.length) return (
    <div className="space-y-3">
      <EmptyCard text="No materials list is linked to this job yet." />
      {manageLinks && <Button asChild variant="outline"><Link href={`/crm/job-links?job=${encodeURIComponent(id)}`}>Review job links</Link></Button>}
    </div>
  );
  return (
    <Card density="compact">
      <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2 space-y-0 pb-3">
        <CardTitle>Equipment</CardTitle>
        <LayoutRow space="group">
          {fieldHistory.map((list, index) => (
            <Link key={list.id} href={moduleHref('projects', list.id)} className="text-sm text-primary hover:underline"
              title={list.name} data-testid={`link-field-history-${list.id}`}>
              Field history{fieldHistory.length > 1 && ` ${index + 1}`}
            </Link>
          ))}
          {data.projects.map(pr => <LayoutRow key={pr.id}>
            <Link href={moduleHref('projects', pr.id)} className="text-sm text-primary hover:underline" data-testid={`link-open-materials-${pr.id}`}>{data.projects.length > 1 ? pr.name : 'Open in Projects'}</Link>
            {has(user?.access, 'inventory') && <Link href={`/inventory/staging?projectId=${encodeURIComponent(pr.id)}`} className="text-sm text-primary hover:underline">Inventory</Link>}
          </LayoutRow>)}
        </LayoutRow>
      </CardHeader>
      <CardContent className="p-0">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Item</TableHead>
              <TableHead>Status</TableHead>
              <TableHead className="text-right">Need</TableHead>
              <TableHead className="hidden text-right sm:table-cell">Ordered</TableHead>
              <TableHead className="hidden text-right md:table-cell">Staged</TableHead>
              <TableHead className="hidden text-right md:table-cell">Installed</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {data.items.map((i) => (
              <TableRow key={i.id} data-testid={`row-equipment-${i.id}`}>
                <TableCell>
                  <div className="font-medium">{i.itemName || i.modelPartSku || '—'}</div>
                  <div className="flex flex-wrap items-center gap-x-3">
                    <span className="text-xs text-muted-foreground">{[i.location, i.system].filter(Boolean).join(' · ')}</span>
                    {canFlag && <FlagNeeded itemId={i.id} name={i.itemName || i.modelPartSku || 'this item'} />}
                  </div>
                </TableCell>
                <TableCell className="text-sm">{i.statusLabel || '—'}</TableCell>
                <TableCell className="text-right tabular-nums">{qty(i.qtyRequired)}</TableCell>
                <TableCell className="hidden text-right tabular-nums sm:table-cell">{qty(i.qtyOrdered)}</TableCell>
                <TableCell className="hidden text-right tabular-nums md:table-cell">{i.qtyStaged ?? (i.staged === 'Yes' ? 'Yes' : '—')}</TableCell>
                <TableCell className="hidden text-right tabular-nums md:table-cell">{i.qtyInstalled ?? (i.installed === 'Yes' ? 'Yes' : '—')}</TableCell>
              </TableRow>
            ))}
            {data.items.length === 0 && <TableRow><TableCell colSpan={6} className="py-8 text-center text-sm text-muted-foreground">No equipment lines.</TableCell></TableRow>}
          </TableBody>
        </Table>
      </CardContent>
    </Card>
  );
}

function TimeTab({ id, manage }: { id: string; manage: boolean }) {
  const { data, isLoading, error, refetch } = useQuery<{ projects: Array<{ id: string; name: string }>; entries: TimeEntry[]; everyone: boolean; totalHours: number }>({ queryKey: [`/api/jobs/${id}/time`] });
  if (error) return <LoadError label="time entries" error={error} retry={() => void refetch()} />;
  if (isLoading || !data) return <p className="text-sm text-muted-foreground">Loading…</p>;
  if (!data.projects.length) return <EmptyCard text="No Timeclock project is linked to this job yet." />;
  return (
    <Card density="compact">
      <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2 space-y-0 pb-3">
        <CardTitle>Time {data.everyone ? '' : '(yours)'}</CardTitle>
        {manage && data.projects.map(project => (
          <Link key={project.id} className="text-sm text-primary hover:underline" href={moduleHref('timeclock', project.id)}>
            {project.name} · View hours
          </Link>
        ))}
        <span className="text-sm text-muted-foreground" data-testid="text-total-hours">{data.totalHours} hours</span>
      </CardHeader>
      <CardContent className="p-0">
        <Table>
          <TableHeader><TableRow><TableHead>Who</TableHead><TableHead>Day</TableHead><TableHead className="text-right">Hours</TableHead></TableRow></TableHeader>
          <TableBody>
            {data.entries.map((e) => (
              <TableRow key={e.id}>
                <TableCell>{e.worker ?? '—'}</TableCell>
                <TableCell>{day(e.clockIn)}</TableCell>
                <TableCell className="text-right tabular-nums">{e.hours ?? 'Open'}</TableCell>
              </TableRow>
            ))}
            {data.entries.length === 0 && <TableRow><TableCell colSpan={3} className="py-8 text-center text-sm text-muted-foreground">No time logged yet.</TableCell></TableRow>}
          </TableBody>
        </Table>
      </CardContent>
    </Card>
  );
}

function PackagesTab({ id }: { id: string }) {
  const { data, isLoading, error, refetch } = useQuery<{ packages: PackageRow[]; candidates?: PackageRow[] }>({ queryKey: [`/api/jobs/${id}/packages`] });
  if (error) return <LoadError label="packages" error={error} retry={() => void refetch()} />;
  if (isLoading || !data) return <p className="text-sm text-muted-foreground">Loading…</p>;
  if (!data.packages.length && !data.candidates?.length) return <EmptyCard text="No Package Track packages are matched to this job’s equipment yet." />;
  return (
    <div className="space-y-2">
      {[...data.packages, ...(data.candidates ?? [])].map((pk) => (
        <Card density="compact" key={pk.id} data-testid={`card-package-${pk.id}`}>
          <CardContent className="flex flex-wrap items-start justify-between gap-2 py-3 text-sm">
            <div className="min-w-0 [overflow-wrap:anywhere]">
              <Link className="font-medium text-primary hover:underline" href={`/protrack/?packageId=${encodeURIComponent(pk.id)}`}>{pk.name || pk.items.join(', ') || 'Package'}</Link>
              {pk.linked === false && <div className="text-xs text-warn">Check PO {pk.poNumber} · Unconfirmed match</div>}
              <div className="break-all text-xs text-muted-foreground">{pk.carrier.toUpperCase()} {pk.trackingNumber}{pk.deliveryLocation ? ` · to ${pk.deliveryLocation}` : ''}</div>
            </div>
            <LayoutRow wrap={false}>
              <Badge variant="secondary">{pk.status.replace(/_/g, ' ')}</Badge>
              <span className="text-xs text-muted-foreground">{pk.actualDelivery ? `Delivered ${day(pk.actualDelivery)}` : pk.estimatedDelivery ? `Due ${day(pk.estimatedDelivery)}` : ''}</span>
            </LayoutRow>
          </CardContent>
        </Card>
      ))}

    </div>
  );
}

function DocumentsTab({ id }: { id: string }) {
  const { data, isLoading, error, refetch } = useQuery<Documents>({ queryKey: [`/api/jobs/${id}/documents`] });
  if (error) return <LoadError label="documents" error={error} retry={() => void refetch()} />;
  if (isLoading || !data) return <p className="text-sm text-muted-foreground">Loading…</p>;
  return (
    <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
      {data.sign && (
        <Card density="compact">
          <CardHeader className="pb-3"><CardTitle>Sign documents</CardTitle></CardHeader>
          <CardContent className="space-y-2 text-sm">
            {data.sign.length === 0 && <p className="text-muted-foreground">No Sign documents linked to this job.</p>}
            {data.sign.map((d) => (
              <Link key={d.id} href={`/sign/documents/${d.id}`} className="flex items-center justify-between gap-2 hover:underline">
                <span className="truncate">{d.title}</span><Badge variant="outline">{d.status}</Badge>
              </Link>
            ))}
          </CardContent>
        </Card>
      )}
      {data.intakes && (
        <Card density="compact">
          <CardHeader className="pb-3"><CardTitle>Site intakes</CardTitle></CardHeader>
          <CardContent className="space-y-2 text-sm">
            {data.intakes.length === 0 && <p className="text-muted-foreground">No intake confirmed for this property.</p>}
            {data.intakes.map((i) => (
              <Link key={i.id} href={`/intake?id=${i.id}`} className="flex min-h-11 items-center justify-between gap-2 hover:underline">
                <span className="truncate">{i.name}</span><span className="text-xs text-muted-foreground">{day(i.updatedAt)}</span>
              </Link>
            ))}
            {data.intakeReview?.length && (
              <div className="border-t pt-3">
                <h3 className="font-medium">{data.intakes.length ? 'Other intakes' : 'Review the site'}</h3>
                {data.intakeReview.map(i => (
                  <Link key={i.id} href={`/intake?id=${i.id}`} className="flex min-h-11 items-center justify-between gap-2 py-2 hover:underline">
                    <span className="min-w-0 [overflow-wrap:anywhere]">{i.name}<span className="block text-xs text-muted-foreground">
                      {i.state === 'previous' ? 'Earlier site · Read only' : i.state === 'unresolved' ? 'Property needed' : 'Site unconfirmed'}
                    </span></span>
                    <span className="shrink-0 font-medium text-primary">{i.state === 'previous' ? 'View' : 'Review'}</span>
                  </Link>
                ))}
              </div>
            )}
          </CardContent>
        </Card>
      )}
    </div>
  );
}

function EmptyCard({ text }: { text: string }) {
  return <Card density="compact"><CardContent className="py-8 text-center text-sm text-muted-foreground">{text}</CardContent></Card>;
}
