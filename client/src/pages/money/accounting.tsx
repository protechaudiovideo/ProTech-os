// Finance → Accounting (docs/features/accounting.md ACC-080..ACC-086), for admins and Account Balances users only
// (business finances, D-39; the server enforces it). QuickBooks Online: the connection, the "Send to QuickBooks"
// switch and options, the item and account mapping, the review list for customers with several possible matches,
// the sync log (what, when, QuickBooks link, status, the error in plain words, Retry) and the backfill. Admins change
// things; Account Balances users look. Works on a phone: cards stack and matching customers use the shared result rows.
import { formatPhone } from '@shared/phone';
import { ClientResult, ClientResults } from '@/components/ds/client-result';
import { LayoutStack, LayoutRow } from '@/components/ui/layout-stack';
import { ChoiceField } from '@/components/ui/choice-field';
import { QuickBooksStatus } from './qbo-status';
import { LoadError } from '@/components/load-error';
import { useEffect, useMemo, useState } from 'react';
import { Link, useSearch } from 'wouter';
import { z } from 'zod';
import { useAuth } from '@/hooks/use-auth';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, ExternalLink, RefreshCw } from 'lucide-react';
import { PageHeader } from '@/components/page-chrome';
import { Button } from '@/components/ui/button';
import { FieldStack } from '@/components/ui/field-stack';
import { Label } from '@/components/ui/label';
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@/components/ui/tabs';
import { Switch } from '@/components/ui/switch';
import { useToast } from '@/hooks/use-toast';
import { get, post, put } from '@/lib/api';
import {
  ITEM_KEYS, ITEM_LABELS, RECORD_KIND_LABELS, RECORD_STATUS_LABELS, type AccountingConfig, type AccountingRecordView, type ItemKey, type RecordStatus,
} from '@shared/accounting';
import { NotFoundPage } from '../main';
import { Chip, errorText, longDay, useSeesFinances, usd } from './common';
import { Pad, Section, StatLine } from '../clean-kit';

interface Status {
  qbo: { state: 'needs_keys' | 'not_connected' | 'connected'; label: string; lastSyncAt: string | null; lastSyncDetail: string | null };
  connected: boolean; sendEnabled: boolean; outboundEnabled: boolean; writing: boolean; blocker: string | null; tokenProblem: string | null; sendingLabel: string;
  counts: { waiting: number; review: number; sent: number; failed: number; skipped: number };
  config: AccountingConfig; lastRunAt: string | null; lastRunDetail: string | null;
  permissions: { change: boolean };
}
interface Ref { id: string | null; name: string; how: string }
interface Mapping {
  connected: boolean;
  items?: Array<{ id: string; name: string; type: string | null }>;
  accounts?: Array<{ id: string; name: string; type: string | null; subType: string | null }>;
  defaults?: { items: Record<ItemKey, Ref>; depositAccount: Ref; feesAccount: Ref; refundAccount: Ref };
}
interface Backfill { rows: Array<{ id: string; what: 'invoice' | 'payment'; label: string; customerName: string | null; amountCents: number; date: string; state: 'new' | 'queued' | 'sent' }>; counts: { new: number; queued: number; sent: number } }

const STATUS_TONE: Record<RecordStatus, 'muted' | 'warn' | 'bad' | 'good' | 'info'> = { waiting: 'info', pending: 'info', review: 'warn', sent: 'good', failed: 'bad', skipped: 'muted' };
const FILTERS = [['all', 'All'], ['waiting', 'Waiting'], ['review', 'Review'], ['failed', 'Failed'], ['sent', 'Sent']] as const;
const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '—');

export function AccountingPage() {
  const finances = useSeesFinances();
  const jobId = new URLSearchParams(useSearch()).get('jobId');
  const crm = useCrmAccess();
  if (!finances || (jobId !== null && !z.uuid().safeParse(jobId).success)) return <NotFoundPage />;
  if (jobId) return (
    <div className="mx-auto max-w-6xl">
      <PageHeader title="Project accounting" description="QuickBooks activity for this project only."
        actions={<Button asChild size="sm" variant="outline"><Link href="/accounting">All accounting</Link></Button>} />
      {crm && <Link className="mb-3 inline-block text-sm text-primary hover:underline" href={`/projects/${jobId}?tab=invoices`}>Back to project invoices</Link>}
      <SyncLog key={jobId} change={false} jobId={jobId} />
    </div>
  );
  return <Accounting />;
}

function useRefresh() {
  const qc = useQueryClient();
  return () => qc.invalidateQueries({ predicate: (q) => String(q.queryKey[0] ?? '').startsWith('/api/accounting') || String(q.queryKey[0] ?? '').startsWith('/api/money') });
}

/** Runs an action, toasts the result and refreshes the page. */
function useDo() {
  const { toast } = useToast();
  const refresh = useRefresh();
  return async <T,>(fn: () => Promise<T>, title: string | ((r: T) => string) | null): Promise<T | undefined> => {
    try {
      const out = await fn();
      if (title) toast({ title: typeof title === 'function' ? title(out) : title });
      await refresh();
      return out;
    } catch (err) {
      toast({ title: 'Not done', description: errorText(err), variant: 'destructive' });
      return undefined;
    }
  };
}

function Accounting() {
  const { data, isLoading, error, refetch } = useQuery<Status>({ queryKey: ['/api/accounting'] });
  const act = useDo();
  if (error) return <LoadError label="accounting" error={error} retry={() => void refetch()} />;
  if (isLoading || !data) return <div className="mx-auto max-w-6xl text-sm text-muted-foreground">Loading…</div>;
  const change = data.permissions.change;
  return (
    <div className="mx-auto max-w-6xl">
      <PageHeader
        title="Accounting"
        description={data.connected ? "Sync invoices, payments, fees and refunds with QuickBooks Online." : "Connect QuickBooks Online before setting up mappings and automatic sync."}
        actions={change && data.connected ? <Button size="sm" variant="outline" onClick={() => act(() => post<{ detail: string }>('/api/accounting/run'), (r) => r.detail)} data-testid="button-sync-now"><RefreshCw /> Sync now</Button> : null}
      />
      {data.tokenProblem && (
        <div className="mb-4 flex items-start gap-2 rounded-xl bg-danger-soft px-3 py-2 text-sm text-red-800 dark:text-red-300" role="alert" data-testid="alert-token-problem">
          <AlertTriangle className="mt-0.5 size-4 shrink-0" /> <span>QuickBooks needs to be connected again. {data.tokenProblem} Nothing is lost: everything waits here until then.</span>
        </div>
      )}
      {!data.connected && <div className="mb-4"><Connection data={data} /></div>}
      <StatLine className="max-sm:[&_dl>div]:px-2" items={[
        { label: 'Waiting', value: data.counts.waiting, testId: 'stat-waiting' }, { label: 'Review', value: data.counts.review, testId: 'stat-review' },
        { label: 'Failed', value: data.counts.failed, testId: 'stat-failed', tone: data.counts.failed > 0 ? 'bad' : undefined }, { label: 'Sent', value: data.counts.sent, testId: 'stat-sent' },
      ]} />
      <div className="grid gap-5 lg:grid-cols-3">
        <div className="min-w-0 space-y-5 lg:col-span-2">
          {data.counts.review > 0 && <ReviewList change={change} />}
          <SyncLog change={change} />
        </div>
        <div className="min-w-0 space-y-5">
          {data.connected && <Connection data={data} />}
          <Sending data={data} />
          <MappingCard data={data} />
          {change && <BackfillCard />}
        </div>
      </div>
    </div>
  );
}

function Connection({ data }: { data: Status }) {
  const act = useDo();
  const change = data.permissions.change;
  const { toast } = useToast();
  useEffect(() => {
    const q = new URLSearchParams(window.location.search).get('qbo');
    if (q === 'connected') toast({ title: 'QuickBooks connected' });
  }, [toast]);
  return (
    <Section title="QuickBooks" testId="card-qbo-connection">
      <Pad className="space-y-2">
        <QuickBooksStatus qbo={data.qbo} testId="text-qbo-connection" />
        {data.lastRunAt && <p className="text-xs text-muted-foreground" data-testid="text-last-run">Last sync {when(data.lastRunAt)}: {data.lastRunDetail}</p>}
        {change && data.qbo.state === 'not_connected' && <Button size="sm" onClick={async () => { const r = await act(() => post<{ url: string }>('/api/money/qbo/connect'), null); if (r) window.location.assign(r.url); }} data-testid="button-accounting-connect">Connect QuickBooks</Button>}
        {change && data.connected && <Button size="sm" variant="ghost" onClick={() => act(() => post('/api/money/qbo/disconnect'), 'Disconnected')} data-testid="button-accounting-disconnect">Disconnect</Button>}
      </Pad>
    </Section>
  );
}

function Sending({ data }: { data: Status }) {
  const act = useDo();
  const change = data.permissions.change;
  const save = (body: { sendEnabled?: boolean; config?: Partial<AccountingConfig> }, title: string) => act(() => put('/api/accounting/settings', body), title);
  return (
    <Section title="Sync settings" testId="card-sending">
      <Pad>
        <label className="flex min-h-9 items-center justify-between gap-3">
          <span className="font-medium">Send to QuickBooks</span>
          <Switch checked={data.sendEnabled} disabled={!change} onCheckedChange={(v) => save({ sendEnabled: v }, v ? 'Sending to QuickBooks is on' : 'Sending to QuickBooks is off')} data-testid="switch-send" aria-label="Send to QuickBooks" />
        </label>
        <p className={`text-xs ${data.writing ? 'text-emerald-700 dark:text-emerald-400' : 'text-muted-foreground'}`} data-testid="text-sending">{data.sendingLabel}</p>
        <LayoutStack className="border-t border-line pt-3">
          <label className="flex min-h-9 items-center justify-between gap-3">
            <span>Each job is a sub-customer</span>
            <Switch checked={data.config.jobsAsSubCustomers} disabled={!change} onCheckedChange={(v) => save({ config: { jobsAsSubCustomers: v } }, 'Saved')} data-testid="switch-subcustomers" aria-label="Each job is a sub-customer" />
          </label>
          <FieldStack>
            <Label htmlFor="acc-lines">Invoice lines</Label>
            <ChoiceField id="acc-lines" className="w-full" disabled={!change} value={data.config.lineMode} onChange={(e) => save({ config: { lineMode: e.target.value as AccountingConfig['lineMode'] } }, 'Saved')} data-testid="select-line-mode">
              <option value="category">By category (equipment and labor)</option>
              <option value="milestone">One line per milestone</option>
            </ChoiceField>
          </FieldStack>
          <label className="flex min-h-9 items-center justify-between gap-3">
            <span>Record Stripe fees as an expense</span>
            <Switch checked={data.config.feesEnabled} disabled={!change} onCheckedChange={(v) => save({ config: { feesEnabled: v } }, 'Saved')} data-testid="switch-fees" aria-label="Record Stripe fees as an expense" />
          </label>
          <p className="text-xs text-muted-foreground">Amounts go exactly as ProTech OS invoiced them: lines are non-taxable in QuickBooks, so its total always matches what the client paid.</p>
        </LayoutStack>
      </Pad>
    </Section>
  );
}

function MappingCard({ data }: { data: Status }) {
  const act = useDo();
  const change = data.permissions.change;
  const { data: m, isLoading, error, refetch } = useQuery<Mapping>({ queryKey: ['/api/accounting/mapping'], enabled: data.connected });
  const [draft, setDraft] = useState<Partial<AccountingConfig> | null>(null);
  useEffect(() => { setDraft(null); }, [data.config]);
  const cfg = { ...data.config, ...(draft ?? {}), items: { ...data.config.items, ...(draft?.items ?? {}) } };
  const accounts = m?.accounts ?? [];
  const pickRef = (list: Array<{ id: string; name: string }>, id: string) => (id ? { id, name: list.find((x) => x.id === id)?.name ?? id } : null);
  const accountSelect = (key: 'depositAccount' | 'feesAccount' | 'refundAccount', label: string, filter: (a: Mapping['accounts'] extends Array<infer A> | undefined ? A : never) => boolean) => (
    <FieldStack key={key}>
      <Label htmlFor={`acc-${key}`}>{label}</Label>
      <ChoiceField id={`acc-${key}`} className="w-full" disabled={!change} value={cfg[key]?.id ?? ''} data-testid={`select-${key}`}
        onChange={(e) => setDraft({ ...(draft ?? {}), [key]: pickRef(accounts, e.target.value) })}>
        <option value="">Default: {m?.defaults?.[key].name}{m?.defaults?.[key].how && m.defaults[key].how !== 'picked' ? ` (${m.defaults[key].how})` : ''}</option>
        {accounts.filter(filter).map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
      </ChoiceField>
    </FieldStack>
  );
  return (
    <Section title="Items and accounts" testId="card-mapping">
      <Pad>
        {!data.connected ? (
          <LayoutStack space="related" className="text-muted-foreground" data-testid="text-mapping-defaults">
            <p>Connect QuickBooks to pick its items and accounts. Until then these defaults are used:</p>
            <ul className="list-disc space-y-0.5 pl-5 text-xs">
              {ITEM_KEYS.map((k) => <li key={k}>{ITEM_LABELS[k].label}: “{data.config.items[k]?.name ?? ITEM_LABELS[k].defaultName}” (found or created)</li>)}
              <li>Payments deposited to: {data.config.depositAccount?.name ?? 'Undeposited Funds'}</li>
              <li>Stripe fees: {data.config.feesAccount?.name ?? 'Merchant fees'} (expense)</li>
              <li>Refunds paid from: {data.config.refundAccount?.name ?? 'the deposit account'}</li>
            </ul>
          </LayoutStack>
        ) : error ? <LoadError label="QuickBooks accounts" error={error} retry={() => void refetch()} /> : isLoading || !m?.defaults ? <p className="text-muted-foreground">Reading QuickBooks…</p> : (
          <>
            {ITEM_KEYS.map((k) => (
              <FieldStack key={k}>
                <Label htmlFor={`acc-item-${k}`}>{ITEM_LABELS[k].label}</Label>
                <ChoiceField id={`acc-item-${k}`} className="w-full" disabled={!change} value={cfg.items[k]?.id ?? ''} data-testid={`select-item-${k}`}
                  onChange={(e) => setDraft({ ...(draft ?? {}), items: { ...(draft?.items ?? {}), [k]: pickRef(m.items ?? [], e.target.value) } })}>
                  <option value="">Default: “{m.defaults!.items[k].name}” ({m.defaults!.items[k].how})</option>
                  {(m.items ?? []).map((i) => <option key={i.id} value={i.id}>{i.name}</option>)}
                </ChoiceField>
                <p className="text-xs text-muted-foreground">{ITEM_LABELS[k].help}</p>
              </FieldStack>
            ))}
            {accountSelect('depositAccount', 'Deposit payments to', (a) => a.type === 'Bank' || a.subType === 'UndepositedFunds' || a.type === 'Other Current Asset')}
            {accountSelect('feesAccount', 'Stripe fees go to', (a) => a.type === 'Expense' || a.type === 'Other Expense' || a.type === 'Cost of Goods Sold')}
            {accountSelect('refundAccount', 'Refunds paid from', (a) => a.type === 'Bank' || a.type === 'Other Current Asset' || a.type === 'Credit Card')}
            {change && <Button size="sm" disabled={!draft} onClick={() => act(() => put('/api/accounting/settings', { config: draft }), 'Mapping saved')} data-testid="button-save-mapping">Save mapping</Button>}
          </>
        )}
      </Pad>
    </Section>
  );
}

function ReviewList({ change }: { change: boolean }) {
  const act = useDo();
  const { data, error, refetch } = useQuery<{ records: AccountingRecordView[] }>({ queryKey: ['/api/accounting/records?status=review&limit=50'] });
  if (error) return <LoadError label="accounting records for review" error={error} retry={() => void refetch()} />;
  if (!data?.records.length) return null;
  return (
    <Section title="Pick the QuickBooks customer" testId="card-review">
      <Pad>
        {data.records.map((r) => (
          <LayoutStack space="related" key={r.id} className="border-b border-line pb-3 last:border-0 last:pb-0" data-testid={`review-${r.id}`}>
            <div className="font-medium">{r.summary.replace(/^Customer · /, '')}</div>
            <p className="text-xs text-muted-foreground">{r.waitingFor}</p>
            {!!r.candidates?.length && (
              <ClientResults aria-label="Matching QuickBooks customers">
                {r.candidates.map((c) => (
                  <li key={c.qboId}>
                    <ClientResult displayName={c.name} detail={[c.email, formatPhone(c.phone), c.why].filter(Boolean).join(' · ')}
                      disabled={!change} data-testid={`button-pick-${c.qboId}`}
                      onClick={() => act(() => post(`/api/accounting/records/${r.id}/pick`, { qboCustomerId: c.qboId }), `Linked to ${c.name}`)} />
                  </li>
                ))}
              </ClientResults>
            )}
            <Button className="self-start" size="sm" variant="ghost" disabled={!change} onClick={() => act(() => post(`/api/accounting/records/${r.id}/pick`, { createNew: true }), 'A new QuickBooks customer will be created')} data-testid={`button-create-new-${r.id}`}>Create a new one</Button>
          </LayoutStack>
        ))}
      </Pad>
    </Section>
  );
}

function useCrmAccess() {
  const { user } = useAuth();
  return !!user && (user.isAdmin || (user.access?.crm ?? 'none') !== 'none');
}

function SyncLog({ change, jobId }: { change: boolean; jobId?: string }) {
  const crm = useCrmAccess();
  const act = useDo();
  const [filter, setFilter] = useState<(typeof FILTERS)[number][0]>('all');
  const [limit, setLimit] = useState(50);
  const key = `/api/accounting/records?status=${filter}&limit=${limit}${jobId ? '&jobId=' + encodeURIComponent(jobId) : ''}`;
  const { data, isLoading, error, refetch } = useQuery<{ records: AccountingRecordView[]; more: boolean }>({ queryKey: [key] });
  return (
    <Section title="Sync log" testId="card-sync-log">
      <Pad>
        <Tabs value={filter} onValueChange={(next) => {
          setFilter(next as typeof filter);
          setLimit(50);
        }}>
          <TabsList aria-label="Show" className="no-scrollbar h-auto max-w-full justify-start overflow-x-auto max-sm:w-full">
            {FILTERS.map(([k, label]) => (
              <TabsTrigger key={k} value={k} density="compact" className="shrink-0 max-sm:grow" data-testid={`filter-${k}`}>
                {label}
              </TabsTrigger>
            ))}
          </TabsList>
          <TabsContent value={filter} className="mt-2 space-y-3">
            {error && <LoadError label="the sync log" error={error} retry={() => void refetch()} />}
            {isLoading && <p className="text-muted-foreground">Loading…</p>}
            {data && data.records.length === 0 && <p className="text-muted-foreground" data-testid="text-log-empty">{filter === 'all'
              ? 'Nothing here yet. Issued invoices and recorded payments show up here as they happen.'
              : { waiting: 'No records waiting to sync.', review: 'No records need review.', failed: 'No failed syncs.', sent: 'No records sent yet.' }[filter]}</p>}
            <ul className="-mx-4 divide-y divide-line border-t border-line empty:hidden" data-testid="list-sync-log">
              {data?.records.map((r) => <LogRow key={r.id} r={r} crm={crm} change={change} onRetry={() => act(() => post<{ record: AccountingRecordView; held: string | null }>(`/api/accounting/records/${r.id}/retry`), (o) => (o.held ? `Queued again. ${o.held}` : RECORD_STATUS_LABELS[o.record.status]))} />)}
            </ul>
            {data?.more && <Button size="sm" variant="outline" className="w-full" onClick={() => setLimit(limit + 50)} data-testid="button-log-more">Show more</Button>}
          </TabsContent>
        </Tabs>
      </Pad>
    </Section>
  );
}

function LogRow({ r, crm, change, onRetry }: { r: AccountingRecordView; crm: boolean; change: boolean; onRetry: () => void }) {
  // The queue already appends the invoice or payment amount to its summary.
  // Keep the amount next to status without dropping other figures (e.g. refunds).
  const amount = usd(r.amountCents);
  const suffix = ` · ${amount}`;
  const includesTotal = r.kind === 'invoice' || r.kind === 'invoice_update' || r.kind === 'payment' || r.kind === 'inbound_payment';
  const title = includesTotal && r.amountCents != null && r.summary.endsWith(suffix)
    ? r.summary.slice(0, -suffix.length) : r.summary;
  const note = r.status === 'failed' ? r.lastError : r.status === 'waiting' || r.status === 'pending' || r.status === 'review' ? r.waitingFor : r.detail;
  const retry = change && (r.status === 'failed' || r.status === 'waiting')
    ? <Button variant="outline" size="sm" onClick={onRetry} data-testid={`button-retry-${r.id}`}>Retry</Button>
    : null;
  const inlineRetry = !note && !r.qboUrl;
  return (
    <li className="px-4 py-2.5" data-testid={`log-${r.id}`}>
      <LayoutRow className="items-start justify-between">
        <div className="min-w-0 flex-1 max-sm:basis-full">
          <div className="break-words font-medium">{title}</div>
          {crm && (r.jobId || r.customerId) && <div className="flex flex-wrap gap-x-3 text-xs text-primary">
            {r.jobId && <Link className="hover:underline" href={`/projects/${r.jobId}?tab=invoices`}>Project invoices</Link>}
            {r.customerId && <Link className="hover:underline" href={`/customers/${r.customerId}`}>Client</Link>}
          </div>}
          <div className="text-xs text-muted-foreground">
            {r.direction === 'in' ? 'From QuickBooks · ' : ''}{RECORD_KIND_LABELS[r.kind]} · {when(r.sentAt ?? r.updatedAt)}
            {r.status === 'failed' && r.nextAttemptAt ? ` · tries again ${when(r.nextAttemptAt)}` : ''}
          </div>
        </div>
        <LayoutRow className="max-w-full">
          {r.amountCents != null && <span className="tabular-nums">{amount}</span>}
          <Chip tone={STATUS_TONE[r.status]} testId={`status-${r.id}`}>{RECORD_STATUS_LABELS[r.status]}</Chip>
          {inlineRetry && retry}
        </LayoutRow>
      </LayoutRow>
      {note && <p className={`mt-1 break-words text-xs ${r.status === 'failed' ? 'text-red-700 dark:text-red-400' : 'text-muted-foreground'}`} data-testid={`note-${r.id}`}>{note}</p>}
      {(r.qboUrl || (!inlineRetry && retry)) && (
        <LayoutRow className="mt-1.5">
          {r.qboUrl && <a href={r.qboUrl} target="_blank" rel="noreferrer" className="inline-flex min-h-8 items-center gap-1 text-xs underline" data-testid={`link-qbo-${r.id}`}>QuickBooks {r.qboType} {r.qboId} <ExternalLink className="size-3" /></a>}
          {retry}
        </LayoutRow>
      )}
    </li>
  );
}

function BackfillCard() {
  const act = useDo();
  const [preview, setPreview] = useState<Backfill | null>(null);
  const fresh = useMemo(() => preview?.rows.filter((r) => r.state === 'new') ?? [], [preview]);
  const { toast } = useToast();
  return (
    <Section title="Send earlier invoices" testId="card-backfill">
      <Pad>
        <p className="text-xs text-muted-foreground">Invoices issued and payments recorded before the sync existed. Check the list first; queued ones go out only while “Send to QuickBooks” is on. An invoice QuickBooks already has (same number, customer and amount) is linked, not made twice.</p>
        <Button size="sm" variant="outline" onClick={async () => { try { setPreview(await get<Backfill>('/api/accounting/backfill')); } catch (err) { toast({ title: 'Not done', description: errorText(err), variant: 'destructive' }); } }} data-testid="button-backfill-preview">Check what would be sent</Button>
        {preview && (
          <LayoutStack space="related" data-testid="list-backfill">
            <p className="text-xs" data-testid="text-backfill-counts">{preview.counts.new} new · {preview.counts.queued} already queued · {preview.counts.sent} already sent</p>
            <ul className="max-h-72 space-y-1 overflow-y-auto">
              {preview.rows.map((r) => (
                <li key={`${r.what}-${r.id}`} className="flex flex-wrap justify-between gap-x-2 border-b py-1 last:border-0">
                  <span className="min-w-0 break-words">{r.label}{r.customerName ? ` · ${r.customerName}` : ''} <span className="text-xs text-muted-foreground">{longDay(r.date)}</span></span>
                  <span className="tabular-nums">{usd(r.amountCents)} <span className="text-xs text-muted-foreground">{r.state === 'new' ? 'new' : r.state === 'queued' ? 'queued' : 'sent'}</span></span>
                </li>
              ))}
            </ul>
            {fresh.length > 0 && (
              <Button className="self-start" size="sm" onClick={async () => {
                const out = await act(() => post<{ invoices: number; payments: number; held: string | null }>('/api/accounting/backfill', {}), (o) => `Queued ${o.invoices} invoice(s) and ${o.payments} payment(s)${o.held ? `. ${o.held}` : ''}`);
                if (out) setPreview(await get<Backfill>('/api/accounting/backfill'));
              }} data-testid="button-backfill-queue">Queue {fresh.length}</Button>
            )}
          </LayoutStack>
        )}
      </Pad>
    </Section>
  );
}
