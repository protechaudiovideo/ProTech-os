// The service desk (plan 5.8; docs/features/money-service.md, SVC-xxx): Tickets, Sites (client sites and their
// equipment register) and Plans. The server decides what each person may see and do (permissions come with each
// answer); technicians never get billing amounts.
import { useState } from 'react';
import { Link, Route, Switch, useLocation } from 'wouter';
import { useQuery } from '@tanstack/react-query';
import { ClipboardList, ExternalLink, MapPin, Plus } from 'lucide-react';
import { PageHeader } from '@/components/page-chrome';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { patch, post } from '@/lib/api';
import {
  BILLING_STATUS_LABELS, CHANNEL_LABELS, COVERAGE_LABELS, planTier, PRIORITY_LABELS, TICKET_CHANNELS, TICKET_PRIORITIES, TICKET_STATUS_LABELS, TICKET_STATUSES,
  WORK_KIND_LABELS, WORK_KINDS, type BillingStatus, type Coverage, type TicketChannel, type TicketPriority, type TicketStatus, type WorkKind,
} from '@shared/service';
import { NotFoundPage } from '../main';
import { Chip, hours, longDay, nativeSelect, shortDay, todayYmd, useAct, usd } from '../money/common';
import { CustomerPicker, ServiceTabs, type ServicePermissions } from './common';
import { SiteDetailPage, SitesPage } from './sites';
import { PlansPage } from './plans';


export default function ServiceApp() {
  return (
    <Switch>
      <Route path="/service" component={TicketsPage} />
      <Route path="/service/tickets/:id">{(p) => <TicketPage key={p.id} id={p.id} />}</Route>
      <Route path="/service/sites" component={SitesPage} />
      <Route path="/service/sites/:id">{(p) => <SiteDetailPage key={p.id} id={p.id} />}</Route>
      <Route path="/service/plans" component={PlansPage} />
      <Route component={NotFoundPage} />
    </Switch>
  );
}

const PRIORITY_TONE: Record<string, 'muted' | 'warn' | 'bad' | 'info'> = { low: 'muted', normal: 'info', high: 'warn', urgent: 'bad' };
const STATUS_TONE: Record<string, 'muted' | 'warn' | 'good' | 'info'> = { new: 'info', scheduled: 'info', in_progress: 'warn', waiting: 'muted', resolved: 'good', closed: 'muted' };
const COVERAGE_TONE: Record<string, 'good' | 'warn' | 'info'> = { covered: 'good', billable: 'warn', warranty: 'info' };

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
  const { data: summary } = useQuery<Summary>({ queryKey: ['/api/service/summary'] });
  const { data, isLoading } = useQuery<{ tickets: TicketRow[]; permissions: ServicePermissions }>({ queryKey: [`/api/service/tickets?status=${status}${q ? `&q=${encodeURIComponent(q)}` : ''}`] });
  return (
    <div className="mx-auto max-w-6xl">
      <ServiceTabs />
      <PageHeader
        title="Service"
        description="Calls, texts, emails and the AI voice line, with each client’s plan and whether the work is covered or billable."
        actions={data?.permissions.works && <Button onClick={() => setAdding(true)} data-testid="button-new-ticket"><Plus /> New ticket</Button>}
      />
      {summary && (
        <div className="mb-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
          {[
            ['Open tickets', summary.open, 'stat-open'], ['High or urgent', summary.urgent, 'stat-urgent'], ['Clients on a plan', summary.plans, 'stat-plans'],
            ['Free work, 30 days', `${hours(summary.freeWork.minutes)} · ${summary.freeWork.tickets} ticket${summary.freeWork.tickets === 1 ? '' : 's'}`, 'stat-free-work'],
          ].map(([label, value, id]) => (
            <Card key={String(id)}><CardContent className="py-3"><div className="text-xs text-muted-foreground">{label}</div><div className="mt-0.5 text-lg font-semibold tabular-nums" data-testid={String(id)}>{value}</div></CardContent></Card>
          ))}
        </div>
      )}
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <select className={`${nativeSelect} w-40`} value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Which tickets" data-testid="select-ticket-status">
          <option value="open">Open</option><option value="closed">Resolved and closed</option><option value="all">All</option>
        </select>
        <Input className="h-9 max-w-xs" placeholder="Search client, title or number" value={q} onChange={(e) => setQ(e.target.value)} data-testid="input-ticket-search" />
      </div>
      {isLoading || !data ? <p className="text-sm text-muted-foreground">Loading…</p> : data.tickets.length === 0 ? (
        <Card><CardContent className="py-10 text-center text-sm text-muted-foreground" data-testid="text-no-tickets">No tickets here.</CardContent></Card>
      ) : (
        <>
          <div className="hidden md:block">
            <Card>
              <Table>
                <TableHeader><TableRow><TableHead>Ticket</TableHead><TableHead>Client</TableHead><TableHead>Status</TableHead><TableHead>Plan</TableHead><TableHead>Assigned</TableHead><TableHead>Opened</TableHead></TableRow></TableHeader>
                <TableBody>
                  {data.tickets.map((t) => (
                    <TableRow key={t.id} data-testid={`row-ticket-${t.number}`}>
                      <TableCell><Link href={`/service/tickets/${t.id}`} className="font-medium hover:underline touch:inline-flex touch:items-center">{t.title}</Link>
                        <div className="mt-0.5 flex gap-1"><Chip tone={PRIORITY_TONE[t.priority]}>{PRIORITY_LABELS[t.priority]}</Chip><Chip>{CHANNEL_LABELS[t.channel] ?? t.channel}</Chip></div></TableCell>
                      <TableCell className="text-sm">{t.customerName ?? <span className="text-muted-foreground">Unknown caller</span>}<div className="text-xs text-muted-foreground">{t.siteName}</div></TableCell>
                      <TableCell><Chip tone={STATUS_TONE[t.status]}>{TICKET_STATUS_LABELS[t.status]}</Chip>{t.scheduledFor && <div className="mt-0.5 text-xs text-muted-foreground">{shortDay(t.scheduledFor)}</div>}</TableCell>
                      <TableCell><Chip tone={COVERAGE_TONE[t.coverage]}>{t.planTier ? planTier(t.planTier)?.name ?? t.planTier : COVERAGE_LABELS[t.coverage]}</Chip></TableCell>
                      <TableCell className="text-sm">{t.assignedName ?? '—'}</TableCell>
                      <TableCell className="text-sm text-muted-foreground">{longDay(t.createdAt)}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </Card>
          </div>
          <div className="space-y-2 md:hidden">
            {data.tickets.map((t) => (
              <Link key={t.id} href={`/service/tickets/${t.id}`} className="block" data-testid={`card-ticket-${t.number}`}>
                <Card><CardContent className="space-y-1 py-3 text-sm">
                  <div className="font-medium">{t.title}</div>
                  <div className="text-xs text-muted-foreground">{t.customerName ?? 'Unknown caller'} · {longDay(t.createdAt)}</div>
                  <div className="flex flex-wrap gap-1"><Chip tone={STATUS_TONE[t.status]}>{TICKET_STATUS_LABELS[t.status]}</Chip><Chip tone={PRIORITY_TONE[t.priority]}>{PRIORITY_LABELS[t.priority]}</Chip><Chip tone={COVERAGE_TONE[t.coverage]}>{COVERAGE_LABELS[t.coverage]}</Chip></div>
                </CardContent></Card>
              </Link>
            ))}
          </div>
        </>
      )}
      {adding && data?.permissions.works && <NewTicketDialog initialCustomer={preset.customer} onClose={() => setAdding(false)} />}
    </div>
  );
}

function NewTicketDialog({ onClose, initialCustomer = null }: { onClose: () => void; initialCustomer?: { id: string; name: string } | null }) {
  const act = useAct();
  const [, navigate] = useLocation();
  const [customer, setCustomer] = useState<{ id: string; name: string } | null>(initialCustomer);
  const [form, setForm] = useState({ title: '', description: '', channel: 'phone', priority: 'normal', contactName: '', contactPhone: '' });
  const set = (k: keyof typeof form) => (e: { target: { value: string } }) => setForm({ ...form, [k]: e.target.value });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-lg">
        <DialogHeader><DialogTitle>New ticket</DialogTitle><DialogDescription>What the client asked for. Covered or billable follows their plan.</DialogDescription></DialogHeader>
        <div className="grid gap-3">
          <div className="grid gap-1.5"><Label>Client</Label><CustomerPicker value={customer} onChange={setCustomer} /></div>
          <div className="grid gap-1.5"><Label htmlFor="t-title">What is wrong</Label><Input id="t-title" value={form.title} onChange={set('title')} placeholder="e.g. Kitchen Sonos keeps dropping" data-testid="input-ticket-title" /></div>
          <div className="grid gap-1.5"><Label htmlFor="t-desc">Details</Label><Textarea id="t-desc" rows={3} value={form.description} onChange={set('description')} /></div>
          <div className="grid grid-cols-2 gap-3">
            <div className="grid gap-1.5"><Label htmlFor="t-channel">How it came in</Label>
              <select id="t-channel" className={nativeSelect} value={form.channel} onChange={set('channel')}>{TICKET_CHANNELS.map((c) => <option key={c} value={c}>{CHANNEL_LABELS[c]}</option>)}</select></div>
            <div className="grid gap-1.5"><Label htmlFor="t-priority">Priority</Label>
              <select id="t-priority" className={nativeSelect} value={form.priority} onChange={set('priority')} data-testid="select-ticket-priority">{TICKET_PRIORITIES.map((c) => <option key={c} value={c}>{PRIORITY_LABELS[c]}</option>)}</select></div>
          </div>
          {!customer && (
            <div className="grid grid-cols-2 gap-3">
              <div className="grid gap-1.5"><Label htmlFor="t-cname">Caller name</Label><Input id="t-cname" value={form.contactName} onChange={set('contactName')} /></div>
              <div className="grid gap-1.5"><Label htmlFor="t-cphone">Caller phone</Label><Input id="t-cphone" inputMode="tel" value={form.contactPhone} onChange={set('contactPhone')} /></div>
            </div>
          )}
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button disabled={form.title.trim().length < 3} data-testid="button-save-ticket" onClick={async () => {
            const t = await act(() => post<{ id: string }>('/api/service/tickets', {
              ...form, customerId: customer?.id, description: form.description || undefined, contactName: form.contactName || undefined, contactPhone: form.contactPhone || undefined,
            }), 'Ticket opened');
            if (t) { onClose(); navigate(`/service/tickets/${t.id}`); }
          }}>Open ticket</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

interface TicketView {
  id: string; number: number; title: string; description: string | null; status: TicketStatus; priority: TicketPriority; channel: TicketChannel; coverage: Coverage;
  customerId: string | null; customerName: string | null; siteId: string | null; siteName: string | null; ovrcUrl: string | null; jobId: string | null; jobName: string | null;
  contactName: string | null; contactPhone: string | null; contactEmail: string | null; assignedUserId: string | null; assignedName: string | null; scheduledFor: string | null;
  rmaUrl: string | null; rmaNote: string | null; resolution: string | null; createdAt: string; createdByName: string | null; createdVia: string;
  plan: { tier: string; billingPeriod: string; renewalDate: string } | null;
  logs: Array<{ id: string; userName: string; kind: WorkKind; minutes: number; free: boolean; note: string | null; workedOn: string }>;
  timeclock: { minutes: number; entries: Array<{ worker: string; date: string; minutes: number }> };
  minutes: { logged: number; free: number; timeclock: number; billable: number };
  billingStatus: BillingStatus; billingMinutes: number | null; billingRateCents?: number | null; billingAmountCents?: number | null; invoiceNumber: string | null;
  permissions: ServicePermissions;
}

function TicketPage({ id }: { id: string }) {
  const act = useAct();
  const { data: t, isLoading, error } = useQuery<TicketView>({ queryKey: [`/api/service/tickets/${id}`] });
  const { data: people } = useQuery<Array<{ id: string; name: string }>>({ queryKey: ['/api/service/people'], enabled: !!t?.permissions.works });
  const [log, setLog] = useState({ kind: 'remote_fix' as WorkKind, minutes: '15', free: true, note: '' });
  const [invoice, setInvoice] = useState('');
  if (error) return <NotFoundPage />;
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
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        <div className="space-y-4 lg:col-span-2">
          <Card>
            <CardContent className="grid grid-cols-1 gap-3 py-4 text-sm sm:grid-cols-2">
              <div className="grid gap-1"><Label className="text-xs">Status</Label>
                <select className={nativeSelect} value={t.status} disabled={!perm.works} onChange={(e) => save({ status: e.target.value })} data-testid="select-ticket-status-detail">
                  {TICKET_STATUSES.map((s) => <option key={s} value={s}>{TICKET_STATUS_LABELS[s]}</option>)}</select></div>
              <div className="grid gap-1"><Label className="text-xs">Priority</Label>
                <select className={nativeSelect} value={t.priority} disabled={!perm.works} onChange={(e) => save({ priority: e.target.value })}>
                  {TICKET_PRIORITIES.map((s) => <option key={s} value={s}>{PRIORITY_LABELS[s]}</option>)}</select></div>
              <div className="grid gap-1"><Label className="text-xs">Assigned to</Label>
                <select className={nativeSelect} value={t.assignedUserId ?? ''} disabled={!perm.works} onChange={(e) => save({ assignedUserId: e.target.value || null })} data-testid="select-ticket-assignee">
                  <option value="">Nobody yet</option>{(people ?? (t.assignedUserId ? [{ id: t.assignedUserId, name: t.assignedName ?? '' }] : [])).map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</select></div>
              <div className="grid gap-1"><Label className="text-xs">Service day (Fridays)</Label>
                <Input type="date" className="h-9" defaultValue={t.scheduledFor ?? ''} disabled={!perm.works} onBlur={(e) => e.target.value !== (t.scheduledFor ?? '') && save({ scheduledFor: e.target.value || null, ...(e.target.value && t.status === 'new' ? { status: 'scheduled' } : {}) })} data-testid="input-ticket-day" /></div>
              <div className="grid gap-1"><Label className="text-xs">Covered or billable</Label>
                <select className={nativeSelect} value={t.coverage} disabled={!perm.runs || ['pending_approval', 'approved', 'invoiced'].includes(t.billingStatus)} onChange={(e) => save({ coverage: e.target.value })} data-testid="select-ticket-coverage">
                  {(['covered', 'billable', 'warranty'] as const).map((c) => <option key={c} value={c}>{COVERAGE_LABELS[c]}</option>)}</select></div>
              <div className="grid gap-1"><Label className="text-xs">Return / RMA link</Label>
                <Input className="h-9" placeholder="https://…" defaultValue={t.rmaUrl ?? ''} disabled={!perm.works} onBlur={(e) => e.target.value !== (t.rmaUrl ?? '') && save({ rmaUrl: e.target.value })} /></div>
              {t.description && <p className="whitespace-pre-wrap text-muted-foreground sm:col-span-2">{t.description}</p>}
              <div className="grid gap-1 sm:col-span-2"><Label className="text-xs">Resolution</Label>
                <Textarea rows={2} defaultValue={t.resolution ?? ''} disabled={!perm.works} onBlur={(e) => e.target.value !== (t.resolution ?? '') && save({ resolution: e.target.value || null })} data-testid="input-ticket-resolution" /></div>
            </CardContent>
          </Card>
          <Card>
            <CardHeader className="pb-3"><CardTitle className="text-base">Work and time</CardTitle></CardHeader>
            <CardContent className="space-y-3 text-sm">
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                {[['Logged', t.minutes.logged], ['Free', t.minutes.free], ['Timeclock', t.minutes.timeclock], ['Billable', t.minutes.billable]].map(([k, v]) => (
                  <div key={String(k)}><div className="text-xs text-muted-foreground">{k}</div><div className="font-semibold tabular-nums" data-testid={`text-minutes-${String(k).toLowerCase()}`}>{hours(Number(v))}</div></div>
                ))}
              </div>
              <div className="divide-y rounded-md border">
                {t.logs.length === 0 && t.timeclock.entries.length === 0 && <p className="px-3 py-2 text-muted-foreground">Nothing logged yet.</p>}
                {t.logs.map((l) => (
                  <div key={l.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
                    <div><span className="font-medium">{WORK_KIND_LABELS[l.kind]}</span> · {l.userName} · {shortDay(l.workedOn)}{l.note ? <div className="text-xs text-muted-foreground">{l.note}</div> : null}</div>
                    <div className="flex items-center gap-1.5">{l.free && <Chip tone="good">Free</Chip>}<span className="tabular-nums">{hours(l.minutes)}</span></div>
                  </div>
                ))}
                {t.timeclock.entries.map((e, i) => (
                  <div key={`tc-${i}`} className="flex items-center justify-between gap-2 px-3 py-2 text-muted-foreground"><span>Timeclock service call · {e.worker} · {shortDay(e.date)}</span><span className="tabular-nums">{hours(e.minutes)}</span></div>
                ))}
              </div>
              {perm.works && (
                <div className="grid grid-cols-1 gap-2 rounded-md bg-muted/40 p-3 sm:grid-cols-[1fr_6rem_1fr_auto] sm:items-end">
                  <div className="grid gap-1"><Label className="text-xs" htmlFor="log-kind">Work</Label>
                    <select id="log-kind" className={nativeSelect} value={log.kind} onChange={(e) => setLog({ ...log, kind: e.target.value as WorkKind, free: e.target.value === 'remote_fix' })}>{WORK_KINDS.map((k) => <option key={k} value={k}>{WORK_KIND_LABELS[k]}</option>)}</select></div>
                  <div className="grid gap-1"><Label className="text-xs" htmlFor="log-min">Minutes</Label><Input id="log-min" className="h-9" type="number" min={1} value={log.minutes} onChange={(e) => setLog({ ...log, minutes: e.target.value })} data-testid="input-log-minutes" /></div>
                  <div className="grid gap-1"><Label className="text-xs" htmlFor="log-note">Note</Label><Input id="log-note" className="h-9" value={log.note} onChange={(e) => setLog({ ...log, note: e.target.value })} /></div>
                  <div className="flex items-center gap-3">
                    <label className="flex items-center gap-1.5 text-xs"><input type="checkbox" checked={log.free} onChange={(e) => setLog({ ...log, free: e.target.checked })} data-testid="check-log-free" /> Free</label>
                    <Button size="sm" disabled={!Number(log.minutes)} data-testid="button-log-work" onClick={async () => {
                      if (await act(() => post(`/api/service/tickets/${t.id}/logs`, { kind: log.kind, minutes: Number(log.minutes), free: log.free, note: log.note || undefined, workedOn: todayYmd() }), 'Logged')) setLog({ ...log, note: '' });
                    }}>Log</Button>
                  </div>
                </div>
              )}
            </CardContent>
          </Card>
        </div>
        <div className="space-y-4">
          <Card>
            <CardHeader className="pb-3"><CardTitle className="text-base">Client</CardTitle></CardHeader>
            <CardContent className="space-y-2 text-sm">
              {t.customerId ? <Link href={`/customers/${t.customerId}`} className="font-medium hover:underline touch:inline-flex touch:items-center">{t.customerName}</Link> : <div className="text-muted-foreground">Not matched to a customer</div>}
              {(t.contactName || t.contactPhone || t.contactEmail) && <div className="text-muted-foreground">{[t.contactName, t.contactPhone, t.contactEmail].filter(Boolean).join(' · ')}</div>}
              <div data-testid="text-ticket-plan">{t.plan ? <Chip tone="good">{planTier(t.plan.tier)?.name ?? t.plan.tier} plan</Chip> : <Chip tone="warn">No service plan</Chip>}</div>
              {t.siteId && <Link href={`/service/sites/${t.siteId}`} className="flex items-center gap-1 text-primary hover:underline"><MapPin className="size-3.5" /> {t.siteName} (equipment)</Link>}
              {t.ovrcUrl && <a href={t.ovrcUrl} target="_blank" rel="noreferrer" className="flex items-center gap-1 text-primary hover:underline">Open in OvrC <ExternalLink className="size-3" /></a>}
              {t.jobId && <Link href={`/projects/${t.jobId}`} className="flex items-center gap-1 text-primary hover:underline"><ClipboardList className="size-3.5" /> {t.jobName}</Link>}
            </CardContent>
          </Card>
          {t.coverage === 'billable' && (perm.runs || perm.finances) && (
            <Card data-testid="card-ticket-billing">
              <CardHeader className="pb-3"><CardTitle className="text-base">Billing</CardTitle></CardHeader>
              <CardContent className="space-y-2 text-sm">
                <div><Chip tone={t.billingStatus === 'invoiced' ? 'good' : t.billingStatus === 'none' ? 'muted' : 'warn'} testId="text-billing-status">{BILLING_STATUS_LABELS[t.billingStatus]}</Chip></div>
                {t.billingMinutes != null && <div>{hours(t.billingMinutes)}{perm.finances && t.billingRateCents != null ? ` × ${usd(t.billingRateCents)}/h = ` : ''}{perm.finances && <span className="font-semibold" data-testid="text-billing-amount">{usd(t.billingAmountCents)}</span>}</div>}
                {t.invoiceNumber && <div className="text-muted-foreground">Invoice {t.invoiceNumber}</div>}
                {perm.runs && ['none', 'prepared'].includes(t.billingStatus) && (
                  <Button size="sm" onClick={() => act(() => post(`/api/service/tickets/${t.id}/billing/prepare`), 'Sent to Ben for approval')} data-testid="button-prepare-billing">Prepare billing for approval</Button>
                )}
                {perm.approve && t.billingStatus === 'pending_approval' && (
                  <div className="flex gap-2">
                    <Button size="sm" onClick={() => act(() => post(`/api/service/tickets/${t.id}/billing/decide`, { decision: 'approve' }), 'Approved')} data-testid="button-approve-billing">Approve</Button>
                    <Button size="sm" variant="outline" onClick={() => act(() => post(`/api/service/tickets/${t.id}/billing/decide`, { decision: 'decline' }), 'Sent back')}>Send back</Button>
                  </div>
                )}
                {perm.finances && t.billingStatus === 'approved' && (
                  <div className="flex gap-2"><Input className="h-8" placeholder="Invoice number" value={invoice} onChange={(e) => setInvoice(e.target.value)} />
                    <Button size="sm" disabled={!invoice.trim()} onClick={() => act(() => post(`/api/service/tickets/${t.id}/billing/invoiced`, { invoiceNumber: invoice.trim() }), 'Invoice recorded')}>Save</Button></div>
                )}
                <p className="text-xs text-muted-foreground">Billable time rounds up to the quarter hour. The invoice itself is made in D-Tools or QuickBooks.</p>
              </CardContent>
            </Card>
          )}
        </div>
      </div>
    </div>
  );
}
