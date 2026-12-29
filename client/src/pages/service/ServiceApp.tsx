import { formatPhone } from '@shared/phone';
import { SearchAddButton } from '@/components/ds/search-dock';
import { DisclosureSummary } from '@/components/ui/disclosure';
import { EmptyState } from '@/components/ds/empty-state';
import { LayoutStack, LayoutRow } from '@/components/ui/layout-stack';
import { ChoiceField } from '@/components/ui/choice-field';
import { PageTools } from '@/shell/PageTools';
import { FilterSwitch } from '../grouped';
import { PageSearch } from '../money/common';
// The service desk (plan 5.8; docs/features/money-service.md, SVC-xxx): Tickets, Sites (client sites and their
// equipment register) and Plans. The server decides what each person may see and do (permissions come with each
// answer); technicians never get billing amounts.
import { LoadError } from '@/components/load-error';
import { useState } from 'react';
import { Link, Route, Switch, useLocation } from 'wouter';
import { useQuery } from '@tanstack/react-query';
import { ChevronRight, ClipboardList, ExternalLink, MapPin } from 'lucide-react';
import { PageHeader } from '@/components/page-chrome';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { FieldStack } from '@/components/ui/field-stack';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { ApiError, patch, post } from '@/lib/api';
import {
  BILLING_STATUS_LABELS, CHANNEL_LABELS, COVERAGE_LABELS, planTier, PRIORITY_LABELS, TICKET_CHANNELS, TICKET_PRIORITIES, TICKET_STATUS_LABELS, TICKET_STATUSES,
  WORK_KIND_LABELS, WORK_KINDS, type BillingStatus, type Coverage, type TicketChannel, type TicketPriority, type TicketStatus, type WorkKind,
} from '@shared/service';
import { NotFoundPage } from '../main';
import { Chip, hours, longDay, shortDay, todayYmd, useAct, usd } from '../money/common';
import { CustomerPicker, serviceForm, ServiceTabs, type ServicePermissions } from './common';
import { Pad, rowLink, rows, Section, StatLine } from '../clean-kit';
import { SiteDetailPage, SitesPage } from './sites';
import {Contracts,ContractDetail,TicketActions,SitePicker} from './Contracts';
import type {ServiceClockEntry,ServiceReturn,TimeMatch} from '@shared/service-guide';
import {CheckIns} from './CheckIns';
import {ReturnWork,TimeReview} from './CaseWork';
import { PlansPage } from './plans';


export default function ServiceApp() {
  return (
    <Switch>
      <Route path="/service/overview"><Contracts overview/></Route>
      <Route path="/service/contracts"><Contracts/></Route>
      <Route path="/service/contracts/:id">{p=><ContractDetail key={p.id} id={p.id}/>}</Route>
      <Route path="/service" component={TicketsPage} />
      <Route path="/service/tickets/:id">{(p) => <TicketPage key={p.id} id={p.id} />}</Route>
      <Route path="/service/sites" component={SitesPage} />
      <Route path="/service/sites/:id">{(p) => <SiteDetailPage key={p.id} id={p.id} />}</Route>
      <Route path="/service/check-ins"><CheckIns/></Route>
      <Route path="/service/check-ins/:id">{p=><CheckIns id={p.id}/>}</Route>
      <Route path="/service/plans" component={PlansPage} />
      <Route component={NotFoundPage} />
    </Switch>
  );
}

function TicketPriorityText({ priority }: { priority: TicketPriority }) {
  const color = priority === 'urgent' ? 'font-medium text-danger' : priority === 'high' ? 'font-medium text-warn' : '';
  return <span className={color}>{PRIORITY_LABELS[priority]}</span>;
}

const STATUS_TONE: Record<string, 'muted' | 'warn' | 'good' | 'info'> = { new: 'info', scheduled: 'info', in_progress: 'warn', waiting: 'muted', resolved: 'good', closed: 'muted' };
const COVERAGE_TONE: Record<string, 'good' | 'warn' | 'info'> = { covered: 'good', billable: 'warn', warranty: 'info', review:'warn' };

interface TicketRow {
  id: string; number: number; title: string; status: TicketStatus; priority: TicketPriority; channel: TicketChannel; coverage: Coverage; scheduledFor: string | null; createdAt: string;
  createdVia: string; billingStatus: BillingStatus; customerName: string | null; siteName: string | null; assignedName: string | null; planTier: string | null;
}
interface Summary { open: number; urgent: number; plans: number; sites: number; freeWork: { days: number; minutes: number; entries: number; tickets: number }; permissions: ServicePermissions }

function TicketsPage() {
  const [status, setStatus] = useState('open');
  const [q, setQ] = useState('');
  // ?new=1&customerId=…&customerName=… (the customer page's "New service ticket") opens the form for that client.
  const [preset] = useState(() => {
    const q = new URLSearchParams(window.location.search);
    const id = q.get('customerId');
    return { open: q.get('new') === '1', customer: id ? { id, name: q.get('customerName') ?? '' } : null };
  });
  const [adding, setAdding] = useState(preset.open);
  const { data: summary, error: summaryError, refetch: retrySummary } = useQuery<Summary>({ queryKey: ['/api/service/summary'] });
  const { data, isLoading, error, refetch } = useQuery<{ tickets: TicketRow[]; permissions: ServicePermissions }>({ queryKey: [`/api/service/tickets?status=${status}${q ? `&q=${encodeURIComponent(q)}` : ''}`] });
  return (
    <div className="w-full min-w-0">
      <ServiceTabs />
      <PageHeader
        title="Tickets"
        description="Track calls, messages and visits. Check coverage at the property before billing."
        className="mb-4"
      />
      <PageTools
        search={<PageSearch aria-label="Search tickets" placeholder="Search tickets" value={q} onChange={(e) => setQ(e.target.value)} data-testid="input-ticket-search" />}
        action={data?.permissions.works && <SearchAddButton label="New ticket" onClick={() => setAdding(true)} data-testid="button-new-ticket" />}
        filters={<ChoiceField density="compact" className="max-w-44 md:max-lg:max-w-28" value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Which tickets" data-testid="select-ticket-status">
          <option value="open">Open</option><option value="closed">Closed</option><option value="all">All</option>
        </ChoiceField>}
      />
      {summaryError && error ? null : summaryError ? <LoadError label="service totals" error={summaryError} retry={() => void retrySummary()} /> : summary && (
        <div>
        <StatLine className="max-sm:[&>dl]:grid max-sm:[&>dl]:w-full max-sm:[&>dl]:grid-cols-2 max-sm:[&>dl]:gap-y-2 max-sm:[&>dl>div:nth-child(even)]:border-r-0 max-sm:[&_dd]:whitespace-normal" items={[
          { label: 'Open tickets', value: summary.open, testId: 'stat-open' }, { label: 'High or urgent', value: summary.urgent, testId: 'stat-urgent', tone: summary.urgent ? 'warn' : undefined },
        ]} />
        <details className="mb-3">
          <DisclosureSummary className="text-brand">Service reports</DisclosureSummary>
          <StatLine items={[
          { label: 'Clients on a plan', value: summary.plans, testId: 'stat-plans' },
          { label: 'Free work, 30 days', value: `${hours(summary.freeWork.minutes)} · ${summary.freeWork.tickets} ticket${summary.freeWork.tickets === 1 ? '' : 's'}`, testId: 'stat-free-work' },
          ]} />
        </details>
        </div>
      )}
      {error ? <LoadError label={summaryError ? "service tickets and totals" : "service tickets"} error={error} retry={() => { void refetch(); if (summaryError) void retrySummary(); }} /> : isLoading || !data ? <p className="text-sm text-muted-foreground">Loading…</p> : data.tickets.length === 0 ? (
        <Section>
          <EmptyState density="compact" testId="text-no-tickets"
            title={q ? 'No matching tickets.' : status === 'open' ? 'No open tickets' : 'No tickets here'}
            onClearFilter={q ? () => setQ('') : undefined}
            action={!q && status === 'open' && <Button type="button" variant="link" size="inline" onClick={() => setStatus('closed')}>View resolved tickets</Button>} />
        </Section>
      ) : (
        <Section>
          <div className="hidden md:block">
              <Table density="compact-tablet">
                <TableHeader><TableRow><TableHead>Ticket</TableHead><TableHead>Client</TableHead><TableHead>Status</TableHead><TableHead>Plan</TableHead><TableHead>Assigned</TableHead><TableHead>Opened</TableHead></TableRow></TableHeader>
                <TableBody>
                  {data.tickets.map((t) => (
                    <TableRow key={t.id} data-testid={`row-ticket-${t.number}`}>
                      <TableCell><Link href={`/service/tickets/${t.id}`} className="font-medium hover:underline touch:inline-flex touch:items-center">{t.title}</Link>
                        <div className="mt-0.5 text-xs text-ink-muted"><TicketPriorityText priority={t.priority} /> · {CHANNEL_LABELS[t.channel] ?? t.channel}</div></TableCell>
                      <TableCell className="text-sm">{t.customerName ?? <span className="text-muted-foreground">Unknown caller</span>}<div className="text-xs text-muted-foreground">{t.siteName}</div></TableCell>
                      <TableCell><Chip className={t.status === 'waiting' ? '[overflow-wrap:normal]' : 'whitespace-nowrap'} tone={STATUS_TONE[t.status]}>{TICKET_STATUS_LABELS[t.status]}</Chip>{t.scheduledFor && <div className="mt-0.5 text-xs text-muted-foreground">{shortDay(t.scheduledFor)}</div>}</TableCell>
                      <TableCell className="text-sm">{t.planTier ? planTier(t.planTier)?.name ?? t.planTier : COVERAGE_LABELS[t.coverage]}</TableCell>
                      <TableCell className="text-sm">{t.assignedName ?? '—'}</TableCell>
                      <TableCell className="text-sm text-muted-foreground">{longDay(t.createdAt)}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
          </div>
          <div className={`${rows} md:hidden`}>
            {data.tickets.map((t) => (
              <Link key={t.id} href={`/service/tickets/${t.id}`} className={`${rowLink} py-2.5`} data-testid={`card-ticket-${t.number}`}>
                <span className="min-w-0 space-y-0.5 [overflow-wrap:anywhere]">
                  <span className="block font-medium">{t.title}</span>
                  <span className="block text-xs text-muted-foreground">{t.customerName ?? 'Unknown caller'} · {longDay(t.createdAt)}</span>
                  <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-ink-muted">
                    <Chip tone={STATUS_TONE[t.status]}>{TICKET_STATUS_LABELS[t.status]}</Chip>
                    <span><TicketPriorityText priority={t.priority} /> · {COVERAGE_LABELS[t.coverage]}</span>
                  </span>
                </span>
                <ChevronRight className="size-4 shrink-0 text-ink-muted opacity-70" />
              </Link>
            ))}
          </div>
        </Section>
      )}
      {adding && data?.permissions.works && <NewTicketDialog initialCustomer={preset.customer} onClose={() => setAdding(false)} />}
    </div>
  );
}

function NewTicketDialog({ onClose, initialCustomer = null }: { onClose: () => void; initialCustomer?: { id: string; name: string } | null }) {
  const act = useAct();
  const [, navigate] = useLocation();
  const [customer, setCustomer] = useState<{ id: string; name: string } | null>(initialCustomer);
  const [siteId,pick]=useState('');
  const [form, setForm] = useState({ title: '', description: '', channel: 'phone', priority: 'normal', contactName: '', contactPhone: '' });
  const set = (k: keyof typeof form) => (e: { target: { value: string } }) => setForm({ ...form, [k]: e.target.value });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className={`max-w-lg ${serviceForm}`}>
        <DialogHeader><DialogTitle>New ticket</DialogTitle><DialogDescription>What the client asked for. Confirm the property and coverage before billing.</DialogDescription></DialogHeader>
        <div className="grid gap-3">
          <FieldStack><Label htmlFor="input-customer-search">Client</Label><CustomerPicker value={customer} onChange={v=>{setCustomer(v);pick('')}} /></FieldStack>
          {customer&&<SitePicker customer={customer.id} onChange={pick}/>}
          <FieldStack><Label htmlFor="t-title">What is wrong</Label><Input autoFocus={!!initialCustomer} id="t-title" value={form.title} onChange={set('title')} placeholder="Kitchen audio cuts out" data-testid="input-ticket-title" /></FieldStack>
          <FieldStack><Label htmlFor="t-desc">Details</Label><Textarea id="t-desc" rows={3} value={form.description} onChange={set('description')} /></FieldStack>
          <div className="grid grid-cols-2 gap-3">
            <FieldStack><Label htmlFor="t-channel">How it came in</Label>
              <ChoiceField id="t-channel" className="w-full" value={form.channel} onChange={set('channel')}>{TICKET_CHANNELS.map((c) => <option key={c} value={c}>{CHANNEL_LABELS[c]}</option>)}</ChoiceField></FieldStack>
            <FieldStack><Label htmlFor="t-priority">Priority</Label>
              <ChoiceField id="t-priority" className="w-full" value={form.priority} onChange={set('priority')} data-testid="select-ticket-priority">{TICKET_PRIORITIES.map((c) => <option key={c} value={c}>{PRIORITY_LABELS[c]}</option>)}</ChoiceField></FieldStack>
          </div>
          {!customer && (
            <div className="grid grid-cols-2 gap-3">
              <FieldStack><Label htmlFor="t-cname">Caller name</Label><Input id="t-cname" value={form.contactName} onChange={set('contactName')} /></FieldStack>
              <FieldStack><Label htmlFor="t-cphone">Caller phone</Label><Input id="t-cphone" inputMode="tel" value={form.contactPhone} onChange={set('contactPhone')} /></FieldStack>
            </div>
          )}
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button disabled={form.title.trim().length < 3} data-testid="button-save-ticket" onClick={async () => {
            const t = await act(() => post<{ id: string }>('/api/service/tickets', {
              ...form, siteId:siteId||undefined, customerId: customer?.id, description: form.description || undefined, contactName: form.contactName || undefined, contactPhone: form.contactPhone || undefined,
            }), 'Ticket opened');
            if (t) { onClose(); navigate(`/service/tickets/${t.id}`); }
          }}>Open ticket</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

interface TicketView {
  returns: ServiceReturn[]; timeMatches:TimeMatch[];
  id: string; number: number; title: string; description: string | null; status: TicketStatus; priority: TicketPriority; channel: TicketChannel; coverage: Coverage;
  customerId: string | null; customerName: string | null; siteId: string | null; siteName: string | null; ovrcUrl: string | null; jobId: string | null; jobName: string | null;
  contactName: string | null; contactPhone: string | null; contactEmail: string | null; assignedUserId: string | null; assignedName: string | null; scheduledFor: string | null;
  rmaUrl: string | null; rmaNote: string | null; resolution: string | null; createdAt: string; createdByName: string | null; createdVia: string;
  agreement?:{id:string;tier:string};
  plan: { tier: string; billingPeriod: string; renewalDate: string } | null;
  logs: Array<{ id: string; userName: string; kind: WorkKind; minutes: number; free: boolean; disposition:'courtesy'|Coverage; note: string | null; workedOn: string }>;
  timeclock: { minutes: number; entries: ServiceClockEntry[] };
  minutes: { logged: number; free: number; timeclock: number; billable: number };
  billingStatus: BillingStatus; billingMinutes: number | null; billingRateCents?: number | null; billingAmountCents?: number | null; invoiceNumber: string | null;
  permissions: ServicePermissions;
}

function TicketPage({ id }: { id: string }) {
  const act = useAct();
  const { data: t, isLoading, error, refetch } = useQuery<TicketView>({ queryKey: [`/api/service/tickets/${id}`] });
  const { data: people } = useQuery<Array<{ id: string; name: string }>>({ queryKey: ['/api/service/people'], enabled: !!t?.permissions.works });
  const [log, setLog] = useState({ kind: 'remote_fix' as WorkKind, minutes: '15', free: true, note: '' });
  const [invoice, setInvoice] = useState('');
  if (error instanceof ApiError && error.status === 404) return <NotFoundPage />;
  if (error) return <LoadError label="this ticket" error={error} retry={() => void refetch()} />;
  if (isLoading || !t) return <div className="mx-auto max-w-6xl text-sm text-muted-foreground">Loading…</div>;
  const perm = t.permissions;
  const save = (body: Record<string, unknown>, title = 'Saved') => act(() => patch(`/api/service/tickets/${t.id}`, body), title);
  return (
    <div className="mx-auto max-w-6xl">
      <ServiceTabs />
      <PageHeader
        title={t.title}
        description={`Ticket ${t.number} · ${t.customerName ?? 'Unknown caller'} · opened ${longDay(t.createdAt)}${t.createdVia === 'bot' ? ' by a bot' : t.createdByName ? ` by ${t.createdByName}` : ''}`}
        actions={<div className="flex flex-wrap gap-1.5"><Chip tone={STATUS_TONE[t.status]} testId="text-ticket-status">{TICKET_STATUS_LABELS[t.status]}</Chip><Chip tone={COVERAGE_TONE[t.coverage]} testId="text-ticket-coverage">{COVERAGE_LABELS[t.coverage]}</Chip></div>}
      />
      <TicketActions id={id} customer={t.customerId} site={t.siteId} permissions={perm}/>
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
        <div className="space-y-5 lg:col-span-2">
          <Section>
            <div className="grid grid-cols-2 gap-x-3 gap-y-3 px-4 py-3 text-sm [&>*]:min-w-0">
              {t.description && <p className="col-span-2 whitespace-pre-wrap [overflow-wrap:anywhere] text-muted-foreground">{t.description}</p>}
              <FieldStack><Label htmlFor="ticket-status" className="text-xs text-ink-muted">Status</Label>
                <ChoiceField id="ticket-status" className="w-full" value={t.status} disabled={!perm.works} onChange={(e) => save({ status: e.target.value })} data-testid="select-ticket-status-detail">
                  {TICKET_STATUSES.map((s) => <option key={s} value={s}>{TICKET_STATUS_LABELS[s]}</option>)}</ChoiceField></FieldStack>
              <FieldStack><Label htmlFor="ticket-priority" className="text-xs text-ink-muted">Priority</Label>
                <ChoiceField id="ticket-priority" className="w-full" value={t.priority} disabled={!perm.works} onChange={(e) => save({ priority: e.target.value })}>
                  {TICKET_PRIORITIES.map((s) => <option key={s} value={s}>{PRIORITY_LABELS[s]}</option>)}</ChoiceField></FieldStack>
              <FieldStack><Label htmlFor="ticket-assignee" className="text-xs text-ink-muted">Assigned to</Label>
                <ChoiceField id="ticket-assignee" className="w-full" value={t.assignedUserId ?? ''} disabled={!perm.works} onChange={(e) => save({ assignedUserId: e.target.value || null })} data-testid="select-ticket-assignee">
                  <option value="">Nobody yet</option>{(people ?? (t.assignedUserId ? [{ id: t.assignedUserId, name: t.assignedName ?? '' }] : [])).map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</ChoiceField></FieldStack>
              <FieldStack><Label htmlFor="ticket-service-day" className="text-xs text-ink-muted">Service day (Fridays)</Label>
                <Input id="ticket-service-day" type="date" defaultValue={t.scheduledFor ?? ''} disabled={!perm.works} onBlur={(e) => e.target.value !== (t.scheduledFor ?? '') && save({ scheduledFor: e.target.value || null, ...(e.target.value && t.status === 'new' ? { status: 'scheduled' } : {}) })} data-testid="input-ticket-day" /></FieldStack>
              <FieldStack className="col-span-2"><Label htmlFor="ticket-resolution" className="text-xs text-ink-muted">Resolution · explain what fixed the issue before closing</Label>
                <Textarea id="ticket-resolution" rows={2} defaultValue={t.resolution ?? ''} disabled={!perm.works} onBlur={(e) => e.target.value !== (t.resolution ?? '') && save({ resolution: e.target.value || null })} data-testid="input-ticket-resolution" /></FieldStack>
            </div>
          </Section>
          <Section title="Work and time">
            <TimeReview id={t.id} matches={t.timeMatches} entries={t.timeclock.entries} canReview={perm.runs&&!['pending_approval','approved','invoiced'].includes(t.billingStatus)}/>
            <div className="grid grid-cols-4 divide-x divide-line border-b border-line py-2 text-sm">
              {[['Logged', t.minutes.logged], ['Free', t.minutes.free], ['Timeclock', t.minutes.timeclock], ['Billable', t.minutes.billable]].map(([k, v]) => (
                <div key={String(k)} className="min-w-0 px-3 max-sm:px-2"><div className="font-semibold tabular-nums" data-testid={`text-minutes-${String(k).toLowerCase()}`}>{hours(Number(v))}</div><div className="text-[11px] text-muted-foreground">{k}</div></div>
              ))}
            </div>
            <LayoutStack className="text-sm">
              <div className={rows}>
                {t.logs.length === 0 && t.timeclock.entries.length === 0 && <p className="px-4 py-2.5 text-muted-foreground">Nothing logged yet.</p>}
                {t.logs.map((l) => (
                  <LayoutRow key={l.id} className="justify-between px-4 py-2">
                    <div><span className="font-medium">{WORK_KIND_LABELS[l.kind]}</span> · {l.userName} · {shortDay(l.workedOn)}{l.note ? <div className="text-xs text-muted-foreground">{l.note}</div> : null}</div>
                    <div className="flex items-center gap-1.5">{l.disposition==="courtesy" ? <Chip tone="good">Courtesy</Chip> : <Chip>{COVERAGE_LABELS[l.disposition]}</Chip>}<span className="tabular-nums">{hours(l.minutes)}</span></div>
                  </LayoutRow>
                ))}
                {t.timeclock.entries.map((e) => (
                  <LayoutRow wrap={false} key={e.id} className="justify-between px-4 py-2 text-muted-foreground">
                    <span className="min-w-0 [overflow-wrap:anywhere]">Time Clock service call · {e.worker} · {shortDay(e.date)}</span>
                    <span className="shrink-0 whitespace-nowrap tabular-nums">{hours(e.minutes)}</span>
                  </LayoutRow>
                ))}
              </div>
              {perm.works && (
                <div className="grid grid-cols-[1fr_5rem] gap-2 border-t border-line bg-surface-sunk/40 px-4 py-3 sm:grid-cols-[1fr_6rem_1fr] sm:items-end">
                  <FieldStack><Label className="text-xs" htmlFor="log-kind">Work</Label>
                    <ChoiceField id="log-kind" className="w-full" value={log.kind} onChange={(e) => setLog({ ...log, kind: e.target.value as WorkKind, free: e.target.value === 'remote_fix' })}>{WORK_KINDS.map((k) => <option key={k} value={k}>{WORK_KIND_LABELS[k]}</option>)}</ChoiceField></FieldStack>
                  <FieldStack><Label className="text-xs" htmlFor="log-min">Minutes</Label><Input id="log-min" type="number" min={1} value={log.minutes} onChange={(e) => setLog({ ...log, minutes: e.target.value })} data-testid="input-log-minutes" /></FieldStack>
                  <FieldStack className="max-sm:col-span-full"><Label className="text-xs" htmlFor="log-note">Note</Label><Input id="log-note" value={log.note} onChange={(e) => setLog({ ...log, note: e.target.value })} /></FieldStack>
                  <LayoutRow className="col-span-full justify-between">
                    <FilterSwitch
                      label="Work billing"
                      value={log.free ? 'free' : 'billable'}
                      onChange={(value) => setLog({ ...log, free: value === 'free' })}
                      options={[
                        { value: 'free', label: 'Free', testId: 'check-log-free' },
                        { value: 'billable', label: 'Billable', testId: 'check-log-billable' },
                      ]}
                    />
                    <Button size="sm" disabled={!Number(log.minutes)} data-testid="button-log-work" onClick={async () => {
                      if (await act(() => post(`/api/service/tickets/${t.id}/logs`, { kind: log.kind, minutes: Number(log.minutes), free: log.free, note: log.note || undefined, workedOn: todayYmd() }), 'Logged ' + log.minutes + (log.free ? ' min · Free' : ' min · Billable'))) setLog({ ...log, note: '' });
                    }}>Log {log.minutes || 0} min · {log.free ? 'Free' : 'Billable'}</Button>
                  </LayoutRow>
                </div>
              )}
            </LayoutStack>
          </Section>
          <Section title="Coverage and returns">
            <div className="grid gap-3 px-4 py-3 text-sm">
              <FieldStack><Label htmlFor="ticket-coverage" className="text-xs text-ink-muted">Covered or billable</Label>
                <ChoiceField id="ticket-coverage" className="w-full" value={t.coverage} disabled={!perm.runs || ['pending_approval', 'approved', 'invoiced'].includes(t.billingStatus)} onChange={(e) => save({ coverage: e.target.value })} data-testid="select-ticket-coverage">
                  {(['review','covered', 'billable', 'warranty'] as const).map((c) => <option key={c} value={c}>{COVERAGE_LABELS[c]}</option>)}</ChoiceField></FieldStack>
              <FieldStack><Label htmlFor="ticket-rma" className="text-xs text-ink-muted">Return / RMA link</Label>
                <Input id="ticket-rma" placeholder="https://…" defaultValue={t.rmaUrl ?? ''} disabled={!perm.works} onBlur={(e) => e.target.value !== (t.rmaUrl ?? '') && save({ rmaUrl: e.target.value })} /></FieldStack>
            </div>
            <ReturnWork ticket={t}/>
          </Section>
        </div>
        <div className="space-y-5">
          <Section title="Client">
            <Pad className="space-y-2">
              {t.customerId ? <Link href={`/customers/${t.customerId}`} className="font-medium hover:underline touch:inline-flex touch:items-center">{t.customerName}</Link> : <div className="text-muted-foreground">Not matched to a customer</div>}
              {(t.contactName || t.contactPhone || t.contactEmail) && <div className="text-muted-foreground">{[t.contactName, formatPhone(t.contactPhone), t.contactEmail].filter(Boolean).join(' · ')}</div>}
              <div data-testid="text-ticket-plan">{t.agreement?<Link className="text-brand" href={`/service/contracts/${t.agreement.id}`}>{planTier(t.agreement.tier)?.name??t.agreement.tier} · Check inclusions</Link>:t.plan ? <Chip tone="good">{planTier(t.plan.tier)?.name ?? t.plan.tier} plan</Chip> : <Chip tone="warn">Verify coverage</Chip>}</div>
              {t.siteId && <Link href={`/service/sites/${t.siteId}`} className="flex items-center gap-1 text-primary hover:underline"><MapPin className="size-3.5" /> {t.siteName} (equipment)</Link>}
              {t.ovrcUrl && <a href={t.ovrcUrl} target="_blank" rel="noreferrer" className="flex items-center gap-1 text-primary hover:underline">Open in OvrC <ExternalLink className="size-3" /></a>}
              {t.jobId && <Link href={`/projects/${t.jobId}`} className="flex items-center gap-1 text-primary hover:underline"><ClipboardList className="size-3.5" /> {t.jobName}</Link>}
            </Pad>
          </Section>
          {t.coverage === 'billable' && (perm.runs || perm.finances) && (
            <Section title="Billing" testId="card-ticket-billing">
              <Pad className="space-y-2">
                <div><Chip tone={t.billingStatus === 'invoiced' ? 'good' : t.billingStatus === 'none' ? 'muted' : 'warn'} testId="text-billing-status">{BILLING_STATUS_LABELS[t.billingStatus]}</Chip></div>
                {t.billingMinutes != null && <div>{hours(t.billingMinutes)}{perm.finances && t.billingRateCents != null ? ` × ${usd(t.billingRateCents)}/h = ` : ''}{perm.finances && <span className="font-semibold" data-testid="text-billing-amount">{usd(t.billingAmountCents)}</span>}</div>}
                {t.invoiceNumber && <div className="text-muted-foreground">Invoice {t.invoiceNumber}</div>}
                {perm.runs && ['none', 'prepared'].includes(t.billingStatus) && (
                  <Button size="sm" onClick={() => act(() => post(`/api/service/tickets/${t.id}/billing/prepare`), 'Sent to Ben for approval')} disabled={t.timeMatches.some(m=>m.sameWork===null)||t.timeclock.entries.some(e=>e.allocation==='held')} data-testid="button-prepare-billing">Prepare billing for approval</Button>
                )}
                {perm.approve && t.billingStatus === 'pending_approval' && (
                  <LayoutRow wrap={false}>
                    <Button size="sm" onClick={() => act(() => post(`/api/service/tickets/${t.id}/billing/decide`, { decision: 'approve' }), 'Approved')} data-testid="button-approve-billing">Approve</Button>
                    <Button size="sm" variant="outline" onClick={() => act(() => post(`/api/service/tickets/${t.id}/billing/decide`, { decision: 'decline' }), 'Sent back')}>Send back</Button>
                  </LayoutRow>
                )}
                {perm.finances && t.billingStatus === 'approved' && (
                  <LayoutRow wrap={false}><Input density="compact" aria-label="Invoice number" placeholder="Invoice number" value={invoice} onChange={(e) => setInvoice(e.target.value)} />
                    <Button size="sm" disabled={!invoice.trim()} onClick={() => act(() => post(`/api/service/tickets/${t.id}/billing/invoiced`, { invoiceNumber: invoice.trim() }), 'Invoice recorded')}>Save</Button></LayoutRow>
                )}
                <p className="text-xs text-muted-foreground">Billable time rounds up to the quarter hour. The invoice itself is made in QuickBooks.</p>
              </Pad>
            </Section>
          )}
        </div>
      </div>
    </div>
  );
}
