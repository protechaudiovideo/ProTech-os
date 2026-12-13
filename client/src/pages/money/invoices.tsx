// The Invoices overview (plan 5.7; MNY-060..063), for admins and Account Balances users only (business finances,
// D-39): what is due or overdue, every job's schedule (invoiced, paid, outstanding), recent payments, QuickBooks
// (read only, off without keys), Stripe (prepared only), labor variance and untagged hours, and the reminder settings.
import { useEffect, useState } from 'react';
import { Link } from 'wouter';
import { useQuery } from '@tanstack/react-query';
import { RefreshCw } from 'lucide-react';
import { PageHeader } from '@/components/page-chrome';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Textarea } from '@/components/ui/textarea';
import { useAuth } from '@/hooks/use-auth';
import { useToast } from '@/hooks/use-toast';
import { post, put } from '@/lib/api';
import { MILESTONE_STATUS_LABELS, type MilestoneStatus, type MoneySettings } from '@shared/money';
import { NotFoundPage } from '../main';
import { Chip, longDay, MILESTONE_TONE, shortDay, useAct, useSeesFinances, usd } from './common';
import { InvoiceChip, type InvoiceRow } from './billing';

interface Overview {
  jobs: Array<{ jobId: string; jobName: string; customerName: string | null; terms: string; totalCents: number; invoicedCents: number; paidCents: number; outstandingCents: number; milestones: number; paidMilestones: number }>;
  due: Array<{ milestoneId: string; jobId: string; jobName: string; customerName: string | null; label: string; dueDate: string; status: MilestoneStatus; daysOverdue: number; amountCents: number; invoiced: boolean; approvalStatus: string; url: string }>;
  heldReminders: number;
  recentPayments: Array<{ id: string; jobId: string; label: string; paidAt: string; paidCents: number; source: string | null }>;
  labor: Array<{ jobId: string; jobName: string; budgetHours: number | null; actualHours: number; varianceHours: number | null; usedPercent: number | null }>;
  untagged: { totalHours: number; untaggedHours: number; untaggedPercent: number | null };
  qbo: { state: 'needs_keys' | 'not_connected' | 'connected'; label: string; lastSyncAt: string | null; lastSyncStatus: string | null; lastSyncDetail: string | null };
  stripe: { label: string };
  permissions: { approve: boolean };
}

export function InvoicesPage() {
  const finances = useSeesFinances();
  if (!finances) return <NotFoundPage />;
  return <Invoices />;
}

function Invoices() {
  const act = useAct();
  const { toast } = useToast();
  const { user } = useAuth();
  const { data, isLoading } = useQuery<Overview>({ queryKey: ['/api/money/overview'] });
  useEffect(() => {
    const q = new URLSearchParams(window.location.search).get('qbo');
    if (q === 'connected') toast({ title: 'QuickBooks connected' });
    if (q === 'failed') toast({ title: 'QuickBooks did not connect', description: 'Try Connect again.', variant: 'destructive' });
  }, [toast]);
  if (isLoading || !data) return <div className="mx-auto max-w-6xl text-sm text-muted-foreground">Loading…</div>;
  const outstanding = data.jobs.reduce((t, j) => t + j.outstandingCents, 0);
  const overdue = data.due.filter((d) => d.status === 'overdue');
  const admin = !!user?.isAdmin;
  return (
    <div className="mx-auto max-w-6xl">
      <PageHeader title="Invoices" description="Invoices issued by ProTech OS and milestone invoices across jobs: what is due, what is overdue and what has been paid." />
      <div className="mb-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
        {[
          ['Invoiced, not paid', usd(outstanding), 'stat-outstanding'], ['Overdue', `${overdue.length} (${usd(overdue.reduce((t, d) => t + d.amountCents, 0))})`, 'stat-overdue'],
          ['Due in 30 days', String(data.due.length - overdue.length), 'stat-due'], ['Reminders held', String(data.heldReminders), 'stat-held'],
        ].map(([k, v, id]) => <Card key={id}><CardContent className="py-3"><div className="text-xs text-muted-foreground">{k}</div><div className="mt-0.5 text-lg font-semibold tabular-nums" data-testid={id}>{v}</div></CardContent></Card>)}
      </div>
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        <div className="space-y-4 lg:col-span-2">
          <IssuedInvoices />
          <Card>
            <CardHeader className="pb-3"><CardTitle className="text-base">Due and overdue</CardTitle></CardHeader>
            <CardContent className="space-y-2 text-sm" data-testid="list-invoices-due">
              {data.due.length === 0 && <p className="text-muted-foreground">Nothing due in the next 30 days.</p>}
              {data.due.map((d) => (
                <a key={d.milestoneId} href={d.url} className="flex flex-wrap items-center justify-between gap-2 rounded-md border px-3 py-2 hover:bg-accent/50" data-testid={`row-due-${d.milestoneId}`}>
                  <div className="min-w-0"><div className="font-medium">{d.customerName ?? d.jobName} · {d.label}</div><div className="text-xs text-muted-foreground">{d.jobName} · due {shortDay(d.dueDate)}{d.approvalStatus === 'pending' ? ' · waiting for Ben' : ''}</div></div>
                  <div className="flex items-center gap-2"><span className="tabular-nums">{usd(d.amountCents)}</span><Chip tone={MILESTONE_TONE[d.status]}>{MILESTONE_STATUS_LABELS[d.status]}{d.status === 'overdue' ? ` ${d.daysOverdue} days` : ''}</Chip></div>
                </a>
              ))}
            </CardContent>
          </Card>
          <Card>
            <CardHeader className="pb-3"><CardTitle className="text-base">Jobs</CardTitle></CardHeader>
            <CardContent className="p-0">
              {data.jobs.length === 0 ? <p className="px-6 pb-4 text-sm text-muted-foreground">No job has an invoice schedule yet. Set one up on the job’s Invoices tab.</p> : (
                <div className="overflow-x-auto">
                  <Table data-testid="table-invoice-jobs">
                    <TableHeader><TableRow><TableHead>Job</TableHead><TableHead className="text-right">Total</TableHead><TableHead className="text-right">Invoiced</TableHead><TableHead className="text-right">Paid</TableHead><TableHead className="text-right">Owed</TableHead></TableRow></TableHeader>
                    <TableBody>
                      {data.jobs.map((j) => (
                        <TableRow key={j.jobId}>
                          <TableCell><a href={`/projects/${j.jobId}?tab=invoices`} className="font-medium hover:underline">{j.customerName ?? j.jobName}</a><div className="text-xs text-muted-foreground">{j.jobName} · {j.terms} · {j.paidMilestones} of {j.milestones} paid</div></TableCell>
                          <TableCell className="text-right tabular-nums">{usd(j.totalCents)}</TableCell>
                          <TableCell className="text-right tabular-nums">{usd(j.invoicedCents)}</TableCell>
                          <TableCell className="text-right tabular-nums">{usd(j.paidCents)}</TableCell>
                          <TableCell className="text-right font-medium tabular-nums">{usd(j.outstandingCents)}</TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              )}
            </CardContent>
          </Card>
          <Card>
            <CardHeader className="pb-3"><CardTitle className="text-base">Labor variance</CardTitle></CardHeader>
            <CardContent className="space-y-2 text-sm" data-testid="list-labor-variance">
              <p className="text-xs text-muted-foreground">
                Last 30 days: {data.untagged.totalHours} h clocked, {data.untagged.untaggedHours} h not on a job{data.untagged.untaggedPercent != null ? ` (${data.untagged.untaggedPercent}%)` : ''}.
              </p>
              {data.labor.length === 0 && <p className="text-muted-foreground">No job has a labor budget or clocked hours yet.</p>}
              {data.labor.map((l) => (
                <Link key={l.jobId} href={`/projects/${l.jobId}`} className="flex items-center justify-between gap-2 hover:underline">
                  <span className="truncate">{l.jobName}</span>
                  <span className="shrink-0 tabular-nums text-muted-foreground">{l.actualHours} h of {l.budgetHours ?? '—'} h{l.varianceHours != null && l.varianceHours > 0 ? <span className="ml-1 text-red-700 dark:text-red-400">+{l.varianceHours} h</span> : null}</span>
                </Link>
              ))}
            </CardContent>
          </Card>
        </div>
        <div className="space-y-4">
          <Card data-testid="card-qbo">
            <CardHeader className="pb-3"><CardTitle className="text-base">QuickBooks</CardTitle></CardHeader>
            <CardContent className="space-y-2 text-sm">
              <Chip tone={data.qbo.state === 'connected' ? 'good' : 'muted'} testId="text-qbo-state">{data.qbo.label}</Chip>
              {data.qbo.lastSyncAt && <p className="text-xs text-muted-foreground">Last read {longDay(data.qbo.lastSyncAt)}: {data.qbo.lastSyncDetail}</p>}
              <p className="text-xs text-muted-foreground">Marks a milestone paid when its QuickBooks invoice has no balance. Sending invoices and payments to QuickBooks is set up on <Link href="/accounting" className="underline" data-testid="link-accounting">Accounting</Link>.</p>
              {admin && data.qbo.state === 'not_connected' && <Button size="sm" onClick={async () => { const r = await act(() => post<{ url: string }>('/api/money/qbo/connect'), null); if (r) window.location.assign(r.url); }} data-testid="button-qbo-connect">Connect QuickBooks</Button>}
              {admin && data.qbo.state === 'connected' && (
                <div className="flex gap-2">
                  <Button size="sm" variant="outline" onClick={() => act(() => post('/api/money/qbo/sync'), 'Read from QuickBooks')}><RefreshCw /> Read now</Button>
                  <Button size="sm" variant="ghost" onClick={() => act(() => post('/api/money/qbo/disconnect'), 'Disconnected')}>Disconnect</Button>
                </div>
              )}
            </CardContent>
          </Card>
          <Card>
            <CardHeader className="pb-3"><CardTitle className="text-base">Stripe</CardTitle></CardHeader>
            <CardContent className="space-y-2 text-sm text-muted-foreground"><p data-testid="text-stripe">{data.stripe.label}</p><Link href="/payments" className="inline-flex min-h-10 items-center text-primary hover:underline" data-testid="link-payments">Payments and payment settings</Link></CardContent>
          </Card>
          <Card>
            <CardHeader className="pb-3"><CardTitle className="text-base">Recent payments</CardTitle></CardHeader>
            <CardContent className="space-y-1 text-sm">
              {data.recentPayments.length === 0 && <p className="text-muted-foreground">None yet.</p>}
              {data.recentPayments.map((p) => <a key={p.id} href={`/projects/${p.jobId}?tab=invoices`} className="flex justify-between gap-2 hover:underline"><span>{p.label} · {shortDay(p.paidAt)}</span><span className="tabular-nums">{usd(p.paidCents)}</span></a>)}
            </CardContent>
          </Card>
          <ReminderSettings admin={admin} />
        </div>
      </div>
    </div>
  );
}

function ReminderSettings({ admin }: { admin: boolean }) {
  const act = useAct();
  const { data } = useQuery<MoneySettings>({ queryKey: ['/api/money/settings'] });
  const [draft, setDraft] = useState<MoneySettings | null>(null);
  useEffect(() => { if (data && !draft) setDraft(data); }, [data, draft]);
  if (!draft) return null;
  return (
    <Card data-testid="card-reminder-settings">
      <CardHeader className="pb-3"><CardTitle className="text-base">Overdue reminders</CardTitle></CardHeader>
      <CardContent className="space-y-3 text-sm">
        <p className="text-xs text-muted-foreground">At 7, 14 and 30 days past due, admins are told in ProTech OS. The client email goes out only when this is on and sending is switched on for ProTech OS; otherwise it is kept as “held”.</p>
        <label className="flex items-center gap-2"><Switch checked={draft.remindersToClient} disabled={!admin} onCheckedChange={(v) => setDraft({ ...draft, remindersToClient: v })} data-testid="switch-reminders-client" /> Email the client</label>
        <div className="grid gap-1.5"><Label htmlFor="rem-from">Send from</Label><Input id="rem-from" disabled={!admin} value={draft.fromEmail} onChange={(e) => setDraft({ ...draft, fromEmail: e.target.value })} placeholder="billing@…" /></div>
        <div className="grid gap-1.5"><Label htmlFor="rem-subject">Subject</Label><Input id="rem-subject" disabled={!admin} value={draft.reminderSubject} onChange={(e) => setDraft({ ...draft, reminderSubject: e.target.value })} /></div>
        <div className="grid gap-1.5"><Label htmlFor="rem-body">Message</Label><Textarea id="rem-body" rows={6} disabled={!admin} value={draft.reminderBody} onChange={(e) => setDraft({ ...draft, reminderBody: e.target.value })} /></div>
        <p className="text-xs text-muted-foreground">Placeholders: {'{firstName} {job} {invoice} {amount} {dueDate} {days} {payLink}'}. Invoices from ProTech OS get their pay link added when the message has no {'{payLink}'}.</p>
        {admin && <Button size="sm" onClick={() => act(() => put('/api/money/settings', draft), 'Saved')} data-testid="button-save-reminders">Save</Button>}
      </CardContent>
    </Card>
  );
}

interface IssuedList { invoices: InvoiceRow[] }

/** Invoices issued by ProTech OS (docs/features/payments.md PAY-001): open ones first; all on request. */
function IssuedInvoices() {
  const [all, setAll] = useState(false);
  const [q, setQ] = useState('');
  const { data } = useQuery<IssuedList>({ queryKey: [`/api/money/invoices?status=${all ? '' : 'open'}&q=${encodeURIComponent(q)}`] });
  return (
    <Card data-testid="card-issued-invoices">
      <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2 space-y-0 pb-3">
        <CardTitle className="text-base">Invoices from ProTech OS</CardTitle>
        <div className="flex flex-wrap items-center gap-2">
          <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search" className="h-9 w-40" data-testid="input-invoice-search" />
          <Button size="sm" variant={all ? 'outline' : 'secondary'} className="min-h-9" onClick={() => setAll(!all)} data-testid="button-invoices-all">{all ? 'Open only' : 'Show all'}</Button>
        </div>
      </CardHeader>
      <CardContent className="space-y-2 text-sm" data-testid="list-issued-invoices">
        {!data && <p className="text-muted-foreground">Loading…</p>}
        {data && data.invoices.length === 0 && <p className="text-muted-foreground">{all ? 'No invoices yet.' : 'No open invoices.'}</p>}
        {data?.invoices.map((i) => (
          <Link key={i.id} href={`/invoices/${i.id}`} className="flex flex-wrap items-center justify-between gap-2 rounded-md border px-3 py-2 hover:bg-accent/50" data-testid={`row-issued-${i.number}`}>
            <div className="min-w-0"><div className="font-medium">{i.number} · {i.customerName ?? i.jobName ?? 'Client'}</div><div className="text-xs text-muted-foreground">{i.kindLabel} · {i.label}{i.dueDate ? ` · due ${shortDay(i.dueDate)}` : ''}</div></div>
            <div className="flex items-center gap-2"><span className="tabular-nums">{usd(i.status === 'paid' ? i.amountCents : i.balanceCents)}</span><InvoiceChip inv={i} /></div>
          </Link>
        ))}
      </CardContent>
    </Card>
  );
}
