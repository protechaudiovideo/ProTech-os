import { listSurface, rowTitle } from '@/components/ui/collection-styles';
import { DToolsArchive } from './dtools-archive';
// The Invoices overview (plan 5.7; MNY-060..063), for admins and Account Balances users only (business finances,
// D-39): what is due or overdue, every job's schedule (invoiced, paid, outstanding), recent payments, QuickBooks
// (read only, off without keys), Stripe (prepared only), labor variance and untagged hours, and the reminder settings.
import { LoadError } from '@/components/load-error';
import { useEffect, useState } from 'react';
import { Link } from 'wouter';
import { useQuery } from '@tanstack/react-query';
import { Archive, Bell, BriefcaseBusiness, ChevronDown, ChevronRight, Ellipsis, RefreshCw, Search } from 'lucide-react';
import { PilotHeader } from '@/shell/PilotHeader';
import { scrollPageTop } from '@/lib/scroll-page';
import { INVOICE_STATUS_LABELS } from '@shared/payments';
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Textarea } from '@/components/ui/textarea';
import { useAuth } from '@/hooks/use-auth';
import { useToast } from '@/hooks/use-toast';
import { post, put } from '@/lib/api';
import { MILESTONE_STATUS_LABELS, type MilestoneStatus, type MoneySettings } from '@shared/money';
import { NotFoundPage } from '../main';
import { Chip, longDay, MILESTONE_TONE, shortDay, useAct, useSeesFinances, usd } from './common';
import { CollectionQueue } from './collection-review';
import { InvoiceChip, type InvoiceRow } from './billing';
import { Field, Pad, rowLink, rows, Section, StatLine } from '../clean-kit';

interface Overview {
  jobs: Array<{ jobId: string; jobName: string; customerName: string | null; terms: string; totalCents: number; invoicedCents: number; paidCents: number; outstandingCents: number; milestones: number; paidMilestones: number }>;
  due: Array<{ milestoneId: string; jobId: string; jobName: string; customerName: string | null; label: string; dueDate: string; status: MilestoneStatus; daysOverdue: number; amountCents: number; invoiced: boolean; approvalStatus: string; url: string }>;
  heldReminders: number;
  summary: { outstanding: number; overdue: number; overdueCents: number; upcoming: number };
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
  const [status, setStatus] = useState('');
  const [search, setSearch] = useState('');
  const { data, isLoading, error, refetch } = useQuery<Overview>({ queryKey: ['/api/money/overview'] });
  useEffect(() => {
    const q = new URLSearchParams(window.location.search).get('qbo');
    if (q === 'connected') toast({ title: 'QuickBooks connected' });
    if (q === 'failed') toast({ title: 'QuickBooks did not connect', description: 'Try Connect again.', variant: 'destructive' });
  }, [toast]);
  if (error) return <LoadError label="invoices" error={error} retry={() => void refetch()} />;
  if (isLoading || !data) return <div className="text-sm text-muted-foreground">Loading…</div>;
  const { outstanding, overdue, overdueCents, upcoming } = data.summary;
  const admin = !!user?.isAdmin;
  return (
    <div className="min-w-0">
      <PilotHeader kind="invoices"
        search={
          <div className="relative flex min-w-0 flex-1 items-center">
            <Search aria-hidden className="pointer-events-none absolute left-3 z-10 size-4 text-ink-muted" />
            <Input type="search" aria-label="Search invoices" value={search} maxLength={100}
              onChange={e => { setSearch(e.target.value); scrollPageTop(); }}
              placeholder="Search invoices" className="min-w-0 pl-9" data-testid="input-invoice-search" />
          </div>
        }
        filters={
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="sm" className="gap-1 px-1 text-ink-muted" data-testid="button-invoices-all">
                {filters[status]}<ChevronDown />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" aria-label="Invoice status">
              <DropdownMenuRadioGroup value={status} onValueChange={value => { setStatus(value); scrollPageTop(); }}>
                {Object.entries(filters).map(([key, label]) => (
                  <DropdownMenuRadioItem key={key} value={key}>{label}</DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
            </DropdownMenuContent>
          </DropdownMenu>
        }
        more={
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="icon" className="size-8" aria-label="Invoice options"><Ellipsis /></Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onSelect={() => jumpTo('archive')}><Archive />D-Tools history</DropdownMenuItem>
              <DropdownMenuItem onSelect={() => jumpTo('jobs')}><BriefcaseBusiness />Jobs and milestones</DropdownMenuItem>
              <DropdownMenuItem onSelect={() => jumpTo('reminders')}><Bell />Overdue reminders</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        }
      />
      <StatLine wrap className="mb-1 border-b border-line [&_dl]:rounded-none [&_dl]:bg-transparent [&_dl]:ring-0 [&_dl]:divide-x-0 [&_dl>div]:px-0 [&_dt]:text-xs" items={[
        { label: 'Invoiced, not paid', value: usd(outstanding), testId: 'stat-outstanding' },
        { label: 'Overdue (' + overdue + ')', value: usd(overdueCents), testId: 'stat-overdue', tone: overdue ? 'bad' : undefined },
        { label: 'Due in 30 days', value: String(upcoming), testId: 'stat-due' }, { label: 'Reminders held', value: String(data.heldReminders), testId: 'stat-held' },
      ]} />
      <IssuedInvoices status={status} q={search} />
      <div className="mt-5 grid grid-cols-1 gap-5 lg:grid-cols-3">
        <div id="invoice-jobs" className="min-w-0 scroll-mt-32 space-y-5 lg:col-span-2">
          <CollectionQueue />
          <Section title="Job milestones due">
            <div className={rows} data-testid="list-invoices-due">
              {data.due.length === 0 && <p className="px-4 py-3 text-sm text-muted-foreground">No job milestones due in the next 30 days.</p>}
              {data.due.map((d) => (
                <a key={d.milestoneId} href={d.url} className={rowLink} data-testid={`row-due-${d.milestoneId}`}>
                  <div className="min-w-0"><div className="font-medium">{d.customerName ?? d.jobName} · {d.label}</div><div className="text-xs text-muted-foreground">{d.jobName} · <span className="whitespace-nowrap">due {shortDay(d.dueDate)}</span>{d.approvalStatus === 'pending' ? ' · waiting for Ben' : ''}</div></div>
                  <div className="flex shrink-0 flex-col items-end gap-0.5"><span className="tabular-nums">{usd(d.amountCents)}</span><Chip tone={MILESTONE_TONE[d.status]}>{MILESTONE_STATUS_LABELS[d.status]}{d.status === 'overdue' ? ` ${d.daysOverdue} days` : ''}</Chip></div>
                </a>
              ))}
            </div>
          </Section>
          <Section title="Jobs">
            {data.jobs.length === 0 ? <p className="px-4 py-3 text-sm text-muted-foreground">No job has an invoice schedule yet. Set one up on the job’s Invoices tab.</p> : (
              <div data-testid="table-invoice-jobs">
                <div className="hidden sm:block">
                  <Table>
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
                <div className={`${rows} sm:hidden`}>
                  {data.jobs.map((j) => (
                    <a key={j.jobId} href={`/projects/${j.jobId}?tab=invoices`} className={`${rowLink} items-start py-2.5`}>
                      <div className="min-w-0"><div className="font-medium">{j.customerName ?? j.jobName}</div><div className="text-xs text-muted-foreground">{j.jobName} · {j.terms} · {j.paidMilestones} of {j.milestones} paid</div>
                        <div className="mt-0.5 text-xs tabular-nums text-muted-foreground">Total {usd(j.totalCents)} · Invoiced {usd(j.invoicedCents)} · Paid {usd(j.paidCents)}</div></div>
                      <div className="shrink-0 text-right"><div className="font-medium tabular-nums">{usd(j.outstandingCents)}</div><div className="text-[11px] text-muted-foreground">Owed</div></div>
                    </a>
                  ))}
                </div>
              </div>
            )}
          </Section>
          <Section title="Labor variance">
            <div className={rows} data-testid="list-labor-variance">
              <p className="px-4 py-2.5 text-xs text-muted-foreground">
                Last 30 days: {data.untagged.totalHours} h clocked, {data.untagged.untaggedHours} h not on a job{data.untagged.untaggedPercent != null ? ` (${data.untagged.untaggedPercent}%)` : ''}.
              </p>
              {data.labor.length === 0 && <p className="px-4 py-2.5 text-sm text-muted-foreground">No job has a labor budget or clocked hours yet.</p>}
              {data.labor.map((l) => (
                <Link key={l.jobId} href={`/projects/${l.jobId}`} className={rowLink}>
                  <span className="min-w-0">{l.jobName}</span>
                  <span className="shrink-0 tabular-nums text-muted-foreground">{l.actualHours} h of {l.budgetHours ?? '—'} h{l.varianceHours != null && l.varianceHours > 0 ? <span className="ml-1 text-red-700 dark:text-red-400">+{l.varianceHours} h</span> : null}</span>
                </Link>
              ))}
            </div>
          </Section>
        </div>
        <div className="min-w-0 space-y-5">
          <div id="invoice-archive" className="scroll-mt-32"><DToolsArchive initial="invoice" /></div>
          <Section title="QuickBooks" testId="card-qbo">
            <Pad>
              <Chip tone={data.qbo.state === 'connected' ? 'good' : 'muted'} testId="text-qbo-state">{data.qbo.label}</Chip>
              {data.qbo.lastSyncAt && <p className="text-xs text-muted-foreground">Last read {longDay(data.qbo.lastSyncAt)}: {data.qbo.lastSyncDetail}</p>}
              <p className="text-xs text-muted-foreground">Marks a milestone paid when its QuickBooks invoice has no balance. Manage the connection, mappings and sending in <Link href="/accounting" className="underline" data-testid="link-accounting">Accounting</Link>.</p>
              {admin && data.qbo.state === 'connected' && (
                <div className="flex gap-2">
                  <Button size="sm" variant="outline" onClick={() => act(() => post('/api/money/qbo/sync'), 'Read from QuickBooks')}><RefreshCw /> Read now</Button>
                </div>
              )}
            </Pad>
          </Section>
          <Section title="Stripe">
            <div className={rows}>
              <p className="px-4 py-2.5 text-sm text-muted-foreground" data-testid="text-stripe">{data.stripe.label}</p>
              <Link href="/payments" className={`${rowLink} text-primary`} data-testid="link-payments">Payments and payment settings<ChevronRight className="size-4 text-ink-muted" /></Link>
            </div>
          </Section>
          <Section title="Recent payments">
            <div className={rows}>
              {data.recentPayments.length === 0 && <p className="px-4 py-2.5 text-sm text-muted-foreground">None yet.</p>}
              {data.recentPayments.map((p) => <a key={p.id} href={`/projects/${p.jobId}?tab=invoices`} className={rowLink}><span className="min-w-0">{p.label} · {shortDay(p.paidAt)}</span><span className="shrink-0 tabular-nums">{usd(p.paidCents)}</span></a>)}
            </div>
          </Section>
          <div id="invoice-reminders" className="scroll-mt-32"><ReminderSettings admin={admin} /></div>
        </div>
      </div>
    </div>
  );
}

function ReminderSettings({ admin }: { admin: boolean }) {
  const act = useAct();
  const { data, error, refetch } = useQuery<MoneySettings>({ queryKey: ['/api/money/settings'] });
  const [draft, setDraft] = useState<MoneySettings | null>(null);
  useEffect(() => { if (data && !draft) setDraft(data); }, [data, draft]);
  if (error) return <LoadError label="reminder settings" error={error} retry={() => void refetch()} />;
  if (!draft) return null;
  return (
    <Section title="Overdue reminders" testId="card-reminder-settings">
      <Pad>
        <p className="text-xs text-muted-foreground">Deposit, service and other standard invoices use email at 7, 14 and 30 days past due when sending is enabled. Progress drafts, texts, final balances and change orders stay with the office for review.</p>
        <label className="flex items-center justify-between gap-2"><span>Email the client</span><Switch checked={draft.remindersToClient} disabled={!admin} onCheckedChange={(v) => setDraft({ ...draft, remindersToClient: v })} data-testid="switch-reminders-client" /></label>
        <Field label="Send from" htmlFor="rem-from"><Input id="rem-from" className="h-9" disabled={!admin} value={draft.fromEmail} onChange={(e) => setDraft({ ...draft, fromEmail: e.target.value })} placeholder="billing@…" /></Field>
        <Field label="Subject" htmlFor="rem-subject"><Input id="rem-subject" className="h-9" disabled={!admin} value={draft.reminderSubject} onChange={(e) => setDraft({ ...draft, reminderSubject: e.target.value })} /></Field>
        <Field label="Message" htmlFor="rem-body"><Textarea id="rem-body" rows={6} disabled={!admin} value={draft.reminderBody} onChange={(e) => setDraft({ ...draft, reminderBody: e.target.value })} /></Field>
        <p className="text-xs text-muted-foreground">Placeholders: {'{firstName} {job} {invoice} {amount} {dueDate} {days} {payLink}'}. Invoices from ProTech OS get their pay link added when the message has no {'{payLink}'}.</p>
        {admin && <Button size="sm" onClick={() => act(() => put('/api/money/settings', draft), 'Saved')} data-testid="button-save-reminders">Save</Button>}
      </Pad>
    </Section>
  );
}

interface IssuedList { invoices: InvoiceRow[] }

const filters: Record<string, string> = { '': 'All invoices', open: 'Open', ...INVOICE_STATUS_LABELS };

function jumpTo(target: 'archive' | 'jobs' | 'reminders') {
  // Wait until the menu restores focus and releases its scroll lock.
  requestAnimationFrame(() => {
    const section = document.getElementById('invoice-' + target);
    const firstControl = section?.querySelector<HTMLElement>('button, a, input');
    if (target === 'archive' && firstControl?.getAttribute('aria-expanded') === 'false') firstControl.click();
    firstControl?.focus({ preventScroll: true });
    section?.scrollIntoView({ block: 'start' });
  });
}

function IssuedInvoices({ status, q }: { status: string; q: string }) {
  const { data, error, refetch } = useQuery<IssuedList>({ queryKey: [`/api/money/invoices?status=${status}&q=${encodeURIComponent(q)}`] });
  const emptyMessage = q.trim() ? 'No invoices match your search.' : status ? 'No invoices with this status.' : 'No invoices yet.';
  const columns = 'grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 md:grid-cols-[1.2fr_1fr_1fr_minmax(6.5rem,0.8fr)_1rem]';
  return (
    <section className={listSurface} aria-label="Invoices from ProTech OS" data-testid="card-issued-invoices">
      <div className={`${columns} hidden border-b border-line px-3 py-2 text-label text-ink-muted md:grid`}>
        <span>Invoice</span><span>Client</span><span>Status</span><span className="text-right">Amount</span>
      </div>
      <div className="divide-y divide-line" data-testid="list-issued-invoices">
        {error && <LoadError label="issued invoices" error={error} retry={() => void refetch()} />}
        {!error && !data && <p className="px-3 py-2 text-sm text-ink-muted">Loading…</p>}
        {data && data.invoices.length === 0 && <p role="status" className="px-3 py-2 text-sm text-ink-muted">{emptyMessage}</p>}
        {data?.invoices.map(i => (
          <Link key={i.id} href={`/invoices/${i.id}`} className={`${columns} px-3 py-2 text-sm hover:bg-surface-sunk`} data-testid={`row-issued-${i.number}`}>
            <div className="min-w-0 [overflow-wrap:anywhere]">
              <div className={rowTitle}>{i.number}{i.sendState === 'uncertain' && ' · Check delivery'}{i.sendState === 'sending' && ' · Sending'}</div>
              <div className="truncate text-small text-ink-muted max-md:hidden" title={i.kindLabel + ' · ' + i.label}>{i.kindLabel} · {i.label}</div>
            </div>
            <div className="col-start-1 row-start-2 truncate text-xs text-ink-muted md:col-auto md:row-auto md:text-sm">
              {i.customerName ?? i.jobName ?? 'Client'}
            </div>
            <div className="col-start-2 row-start-2 text-right md:col-auto md:row-auto md:text-left">
              <InvoiceChip inv={i} />
            </div>
            <div className="col-start-2 row-start-1 text-right font-medium tabular-nums [overflow-wrap:anywhere] md:col-auto md:row-auto">
              {usd(i.status === 'paid' ? i.amountCents : i.balanceCents)}
              {i.dueDate && <div className="text-xs font-normal text-ink-muted max-md:hidden">Due {shortDay(i.dueDate)}</div>}
            </div>
            <ChevronRight className="hidden size-4 text-ink-muted md:block" />
          </Link>
        ))}
      </div>
    </section>
  );
}
