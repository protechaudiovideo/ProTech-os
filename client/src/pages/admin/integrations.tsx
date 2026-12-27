import { LayoutRow, LayoutStack } from '@/components/ui/layout-stack';
import { StatusBadge } from '@/components/ds/status-badge';
// Google Calendar shares one read-only connection across apps. Other providers use individual switches.
import { FieldStack } from '@/components/ui/field-stack';
import { DisclosureSummary } from '@/components/ui/disclosure';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { Link, useSearch } from 'wouter';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AudioLines, Camera, List, ChevronRight, Hash, Mail, Mic, Phone, Sparkles, Route, CalendarCheck, CheckCircle2, CircleAlert, CirclePause, Copy, KeyRound } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { useToast } from '@/hooks/use-toast';
import { ApiError, del, patch, post, put } from '@/lib/api';
import { PageHeader } from '../main';
import { AdminNav } from './nav';
import { ClientPortalCard, usePortalSettings } from './client-portal-card';
import { CompanyCamCard, CONNECTION_KEY, type CompanyCamConnection } from './companycam-card';
import { GoogleCalendarConnectionSection, type CalendarConnection } from './google-calendar-section';
import { Tag } from '../clean-kit';
import { OpenRouterCard, OpenRouterState, useOpenRouter } from './openrouter-card';

interface EventRow { id: string; kind: string; status: string; summary: string; createdAt: string }
interface KeyState { source: 'settings' | 'pasted' | null; hint: string | null }
interface PlaudDetails {
  webhookSecret: { set: boolean; hint: string | null; signatureReady: boolean; updatedAt: string | null };
  zapierPath: string;
  signedPath: string;
  deepgram: KeyState;
  salesDrafts?: boolean;
  openai?: KeyState;
  preferences?: { source: 'settings' | 'pasted' | 'unavailable' | null; pageId?: string };
  pastingEnabled: boolean;
}
interface Integration {
  key: 'justcall' | 'fireflies' | 'google_calendar' | 'slack' | 'plaud';
  name: string;
  description: string;
  envNeeded: string[];
  sends: boolean;
  enabled: boolean;
  config: { channels?: Record<string, string> };
  status: { state: 'needs_keys' | 'off' | 'connected'; label: string; missing: string[]; sendingHeld: boolean; outboundEnabled: boolean };
  webhookPath: string | null;
  lastEvent: EventRow | null;
  recentEvents: EventRow[];
  counts: { total: number; last30: number };
  calendars?: string[];
  connection?: CalendarConnection;
  plaud?: PlaudDetails;
}
interface ListResponse { items: Integration[]; slackKinds: Array<{ key: string; label: string }> }

const KEY = '/api/admin/integrations';
const errorText = (err: unknown) => (err instanceof ApiError ? err.message : 'Something went wrong.');
const when = (iso: string) => new Date(iso).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });
const STATUS_WORDS: Record<string, string> = {
  filed: 'Filed', review: 'To review', ignored: 'Ignored', held: 'Held', sent: 'Sent', error: 'Problem', processing: 'Working',
};

const services = {
  google_calendar: { icon: CalendarCheck, detail: 'Work calendars and scheduling conflicts' },
  slack: { icon: Hash, detail: 'Team notifications and channel routing' },
  justcall: { icon: Phone, detail: 'Incoming calls and call records' },
  fireflies: { icon: Mic, detail: 'Meeting summaries and action items' },
  plaud: { icon: AudioLines, detail: 'Recordings, proposal drafts and API keys' },
};
type Entry = {
  key: string; name: string; icon: typeof Phone; detail: string;
  status: ReactNode; editor: ReactNode;
};

export function IntegrationsPage() {
  const { data, isLoading, isError, refetch } = useQuery<ListResponse>({ queryKey: [KEY] });
  const portal = usePortalSettings();
  const router = useOpenRouter();
  const company = useQuery<CompanyCamConnection>({ queryKey: [CONNECTION_KEY] });
  const search = new URLSearchParams(useSearch());
  const section = search.has('calendar') || search.has('calendar_error') ? 'google_calendar' : search.get('section');
  const providers = data?.items.find(item => item.key === 'plaud')?.plaud;
  const entries = new Map<string, Entry>();
  if (data) for (const item of data.items) {
    entries.set(item.key, {
      ...services[item.key], key: item.key, name: item.name,
      status: item.status.sendingHeld && item.status.state === 'connected' && item.sends
        ? <Tag tone="warn">Sending held</Tag> : <ConnectionState status={item.status} />,
      editor: <IntegrationCard item={item} slackKinds={data.slackKinds} />,
    });
  }
  if (providers) entries.set('ai', {
    key: 'ai', name: 'Shared AI services', icon: Sparkles, detail: 'OpenAI drafts and Deepgram transcription',
    status: providers.openai?.source && providers.deepgram.source
      ? <Tag tone="good">Keys saved</Tag> : <Tag tone="warn">Setup needed</Tag>,
    editor: <SharedAiCard details={providers} />,
  });
  entries.set('openrouter', {
    key: 'openrouter', name: 'OpenRouter', icon: Route, detail: 'Product research, testing and limits',
    status: <OpenRouterState router={router} />,
    editor: <OpenRouterCard router={router} connection={search.get('connection')} />,
  });
  const delivery = portal.data?.status;
  const email = delivery?.email.held === null;
  const sms = delivery?.sms.held === null;
  if (delivery) entries.set('client-portal', {
    key: 'client-portal', name: 'Client portal', icon: Mail, detail: 'Proposal delivery, reminders and message templates',
    status: <Tag tone={email || sms ? 'good' : 'muted'}>
      {email ? sms ? 'Email & SMS' : 'Email on' : sms ? 'SMS on' : 'Sending held'}
    </Tag>,
    editor: <ClientPortalCard />,
  });
  if (company.data && !company.data.retired) entries.set('companycam', {
    key: 'companycam', name: 'CompanyCam', icon: Camera, detail: 'Read-only access to historical job photos',
    status: company.data.connected ? <Tag tone="good">Connected</Tag> : <Tag>Off</Tag>,
    editor: <CompanyCamCard />,
  });
  const groups = [
    { title: 'Scheduling and communication', keys: ['google_calendar', 'slack', 'justcall', 'client-portal'] },
    { title: 'Meetings and AI', keys: ['fireflies', 'plaud', 'ai', 'openrouter'] },
    { title: 'Maintenance', keys: ['companycam'] },
  ];
  const selected = section ? entries.get(section) : undefined;
  const previous = useRef<string | undefined>(undefined);

  useEffect(() => {
    if (selected) document.getElementById('all-integrations')?.focus();
    else if (previous.current) document.getElementById('service-' + previous.current)?.focus();
    previous.current = selected?.key;
  }, [selected?.key]);

  return (
    <>
      <AdminNav />
      <div className="mx-auto max-w-4xl">
        <PageHeader title="Integrations" />
        {selected ? (
          <Link id="all-integrations" href="/admin/integrations" className="mb-2 inline-flex min-h-10 items-center gap-1 text-sm font-medium text-brand-ink hover:underline">
            <List aria-hidden className="size-4" />All integrations
          </Link>
        ) : (
          <div className="space-y-5" data-testid="integration-directory">
            {(isLoading || portal.isLoading || company.isLoading) &&
              <p role="status" className="text-sm text-ink-muted">Checking connections…</p>}
            {[
              { failed: isError, name: 'Shared connections', retry: refetch },
              { failed: portal.isError, name: 'Client portal', retry: portal.refetch },
              { failed: company.isError, name: 'CompanyCam', retry: company.refetch },
            ].map(({ failed, name, retry }) => failed && (
              <p key={name} role="alert" className="text-sm text-destructive">{name} unavailable.{' '}
                <Button type="button" variant="link" size="inline" className="underline" onClick={() => void retry()}>Retry</Button>
              </p>
            ))}
            {groups.map(({ title, keys }) => {
              const rows = keys.map(key => entries.get(key)).filter((row): row is Entry => !!row);
              if (!rows.length) return null;
              return <section key={title}>
                <h2 className="mb-2 px-1 text-sm font-semibold text-ink-muted">{title}</h2>
                <div className="divide-y divide-line overflow-hidden rounded-2xl border border-line bg-surface shadow-sm">
                  {rows.map(({ key, icon: Icon, name, detail, status }) => (
                    <Link key={key} href={'/admin/integrations?section=' + key} id={'service-' + key} data-testid={'service-' + key}
                      className="flex min-h-14 items-center gap-3 px-3.5 py-3 transition-colors hover:bg-accent focus-visible:bg-accent">
                      <span className="grid size-8 shrink-0 place-items-center rounded-[10px] bg-brand-soft text-brand-ink">
                        <Icon aria-hidden className="size-[18px]" />
                      </span>
                      <span className="grid min-w-0 flex-1 items-center gap-x-3 gap-y-1 sm:grid-cols-[1fr_auto]">
                        <span className="text-sm font-medium">{name}
                          <span className="mt-0.5 block text-xs font-normal leading-4 text-ink-muted">{detail}</span>
                        </span>
                        <span className="flex">{status}</span>
                      </span>
                      <ChevronRight aria-hidden className="size-4 shrink-0 text-ink-muted" />
                    </Link>
                  ))}
                </div>
              </section>;
            })}
          </div>
        )}
        {/* Keep drafts and one-time webhook results intact when switching services. */}
        {Array.from(entries.values(), ({ key, editor }) => (
          <div key={key} hidden={selected?.key !== key} className="min-w-0 [overflow-wrap:anywhere]">{editor}</div>
        ))}
      </div>
    </>
  );
}

function SharedAiCard({ details }: { details: PlaudDetails }) {
  return (
    <section className="min-w-0 space-y-3 rounded-xl bg-surface px-4 py-3 text-sm ring-1 ring-line/70" data-testid="card-shared-ai">
      <h2 className="text-[15px] font-semibold">Shared AI services</h2>
      <LayoutStack space="related">
        <LayoutRow>
          <span className="font-medium">OpenAI · Sales drafts</span>
          <Tag tone={details.salesDrafts ? 'good' : 'muted'}>{details.salesDrafts ? 'Enabled' : details.openai?.source ? 'Test required' : 'Off'}</Tag>
        </LayoutRow>
        <p className="text-muted-foreground">GPT-6.3 Astra prepares room-by-room proposal drafts for review. Automatic sales drafts and drafts requested by editors use this key.</p>
      </LayoutStack>
      <LayoutStack space="related">
        <LayoutRow>
          <span className="font-medium">Deepgram</span>
          <Tag tone={details.deepgram.source ? 'good' : 'warn'}>{details.deepgram.source ? 'Key configured' : 'Key missing'}</Tag>
        </LayoutRow>
        <p className="text-muted-foreground">Transcribes photo notes and consultation recordings. Use a Member key for live photo dictation.</p>
      </LayoutStack>
      <p className="text-xs text-muted-foreground">This shows saved configuration. Studio checks its own provider separately.</p>
      <Link className="inline-flex min-h-10 items-center font-medium text-primary" href="/admin/integrations?section=plaud">Manage keys in Plaud →</Link>
    </section>
  );
}

function CalendarAccess({ item }: { item: Integration }) {
  const count = item.connection?.calendarIds.length ?? 0;
  return (
    <LayoutStack space="tight" className="text-[13px] text-muted-foreground" data-testid="calendar-access">
      <p>Auto SMS, Time Clock, Projects and conflict checks share this connection. ProTech OS won’t add or edit Google events.</p>
      {item.connection?.connected && (
        <p className="font-medium text-foreground">
          {count} work {count === 1 ? 'calendar' : 'calendars'} selected
        </p>
      )}
    </LayoutStack>
  );
}

function ConnectionState({ status }: { status: Integration['status'] }) {
  const connected = status.state === 'connected';
  const setup = status.state === 'needs_keys';
  return (
    <StatusBadge density="compact" tone={connected ? 'ok' : setup ? 'warn' : 'neutral'} dot={false} testId="badge-status">
      {connected ? <><CheckCircle2 aria-hidden />Connected</> : setup ? 'Setup needed' : <><CirclePause aria-hidden />Off</>}
    </StatusBadge>
  );
}

function IntegrationCard({ item, slackKinds }: { item: Integration; slackKinds: ListResponse['slackKinds'] }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const isCalendar = item.key === 'google_calendar';
  const toggle = useMutation({
    mutationFn: (enabled: boolean) => patch(`${KEY}/${item.key}`, { enabled }),
    onSuccess: () => qc.invalidateQueries({ queryKey: [KEY] }),
    onError: (err) => toast({ title: 'Not saved', description: errorText(err), variant: 'destructive' }),
  });
  return (
    <section className="min-w-0 overflow-hidden rounded-xl bg-surface ring-1 ring-line/70" data-testid={`card-integration-${item.key}`}>
      <div className="px-4 pb-2 pt-3">
        <LayoutRow wrap={false} space="group" className="items-start justify-between">
          <div className="min-w-0">
            <h2 className="flex flex-wrap items-center gap-1.5 text-[15px] font-semibold leading-5">
              {item.name}
              <ConnectionState status={item.status} />
              {isCalendar && <Tag tone="info">Read only</Tag>}
            </h2>
            {!isCalendar && <p className="mt-0.5 text-[13px] text-muted-foreground">{item.description}</p>}
          </div>
          {!isCalendar && (
            <LayoutRow wrap={false} className="shrink-0 pt-0.5">
              <Label htmlFor={`switch-${item.key}`} className="text-[13px] text-muted-foreground">{item.enabled ? 'On' : 'Off'}</Label>
              <Switch
                id={`switch-${item.key}`}
                checked={item.enabled}
                disabled={toggle.isPending}
                onCheckedChange={(v) => toggle.mutate(v)}
                aria-label={`${item.name} on or off`}
                data-testid={`switch-${item.key}`}
              />
            </LayoutRow>
          )}
        </LayoutRow>
      </div>
      <LayoutStack className="px-4 pb-3 text-sm">
        {isCalendar ? <CalendarAccess item={item} /> : (
          <p className={`flex gap-2 ${item.status.state === 'needs_keys' ? 'text-destructive' : ''}`} data-testid={`text-status-${item.key}`}>
            {item.status.state === 'connected' ? <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-primary" /> : <CircleAlert className="mt-0.5 size-4 shrink-0" />}
            <span className="min-w-0 [overflow-wrap:anywhere]">{item.status.label}</span>
          </p>
        )}
        {item.status.sendingHeld && item.key !== 'google_calendar' && (
          <p className="text-muted-foreground" data-testid={`text-held-${item.key}`}>Outbound sending is off. ProTech OS holds outgoing messages.</p>
        )}
        {item.key === 'justcall' && <CallSetup missing={item.status.missing.length > 0} />}
        {item.key === 'fireflies' && (
          <>
            <p className="text-muted-foreground">Choose Meeting Summarized in Fireflies. Unmatched meetings go to <Link href="/crm/review" className="underline">review</Link> and action items go to the <Link href="/inbox" className="underline">Inbox</Link>.</p>
            {item.webhookPath && <CopyLine value={window.location.origin + item.webhookPath} />}
            <MeetingKey which="api" missing={item.status.missing.includes('FIREFLIES_API_KEY')} />
            <MeetingKey which="webhook" missing={item.status.missing.includes('FIREFLIES_WEBHOOK_SECRET')} />
          </>
        )}
        {item.key === 'google_calendar' && item.connection && <GoogleCalendarConnectionSection connection={item.connection} />}
        {item.key === 'google_calendar' && <CalendarSection key={JSON.stringify([item.connection?.connectedAt, item.connection?.calendarIds])} item={item} />}
        {item.key === 'slack' && <SlackSection item={item} kinds={slackKinds} />}
        {item.key === 'plaud' && item.plaud && <PlaudSection details={item.plaud} />}
        <LastEvents item={item} />
      </LayoutStack>
    </section>
  );
}

function LastEvents({ item }: { item: Integration }) {
  const [open, setOpen] = useState(false);
  const last = item.lastEvent;
  return (
    <div className="-mx-4 border-t border-line px-4 pt-2.5">
      <LayoutRow className="justify-between">
        <div className="min-w-0" data-testid={`text-last-event-${item.key}`}>
          <span className="text-xs text-muted-foreground">Last event: </span>
          {last ? <span>{last.summary} <span className="text-xs text-muted-foreground">· {when(last.createdAt)}</span></span> : <span className="text-muted-foreground">Nothing yet</span>}
        </div>
        {item.recentEvents.length > 1 && (
          <Button variant="ghost" size="sm" onClick={() => setOpen(!open)}>{open ? 'Hide' : `Recent (${item.counts.last30} in 30 days)`}</Button>
        )}
      </LayoutRow>
      {open && (
        <ul className="mt-2 space-y-1.5">
          {item.recentEvents.map((e) => (
            <li key={e.id} className="flex flex-wrap items-center gap-2 text-xs">
              <Tag tone={e.status === 'error' ? 'bad' : 'muted'}>{STATUS_WORDS[e.status] ?? e.status}</Tag>
              <span className="min-w-0 break-words">{e.summary}</span>
              <span className="text-muted-foreground">{when(e.createdAt)}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function SlackSection({ item, kinds }: { item: Integration; kinds: ListResponse['slackKinds'] }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [channels, setChannels] = useState<Record<string, string>>(() => ({ ...(item.config.channels ?? {}) }));
  const save = useMutation({
    mutationFn: () => patch(`${KEY}/slack`, { channels }),
    onSuccess: () => { toast({ title: 'Channels saved' }); qc.invalidateQueries({ queryKey: [KEY] }); },
    onError: (err) => toast({ title: 'Not saved', description: errorText(err), variant: 'destructive' }),
  });
  const test = useMutation({
    mutationFn: () => post<{ status: string; error?: string }>(`${KEY}/slack/test`),
    onSuccess: (r) => {
      const words: Record<string, string> = {
        sent: 'Test message sent.', held: 'Held: sending (OUTBOUND_ENABLED) is off, so nothing was sent.', off: 'Slack is off or has no token.',
        no_channel: 'Pick the “Order shipped” channel first.', error: `Slack said no: ${r.error ?? 'error'}`, duplicate: 'Already sent.',
      };
      toast({ title: words[r.status] ?? r.status });
      qc.invalidateQueries({ queryKey: [KEY] });
    },
  });
  return (
    <LayoutStack space="related">
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        {kinds.map((k) => (
          <FieldStack key={k.key}>
            <Label htmlFor={`slack-${k.key}`} className="text-xs">{k.label}</Label>
            <Input id={`slack-${k.key}`} placeholder="#channel" value={channels[k.key] ?? ''} onChange={(e) => setChannels({ ...channels, [k.key]: e.target.value })} data-testid={`input-slack-${k.key}`} />
          </FieldStack>
        ))}
      </div>
      <LayoutRow>
        <Button size="sm" onClick={() => save.mutate()} disabled={save.isPending} data-testid="button-save-slack">Save channels</Button>
        <Button size="sm" variant="outline" onClick={() => test.mutate()} disabled={test.isPending} data-testid="button-test-slack">Send a test</Button>
      </LayoutRow>
    </LayoutStack>
  );
}

interface CheckResult {
  slot: { source: 'google' | 'protech_os'; complete: boolean; free: boolean; conflicts: Array<{ title: string; start: string; end: string }>; note?: string };
  rules: { ok: boolean; errors: Array<{ code: string; message: string }>; warnings: Array<{ code: string; message: string }> } | null;
}

function CalendarSection({ item }: { item: Integration }) {
  const [form, setForm] = useState({ title: '', description: '', location: '', start: '', end: '' });
  const [result, setResult] = useState<CheckResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const check = useMutation({
    mutationFn: () => post<CheckResult>('/api/integrations/calendar/check', {
      start: new Date(form.start).toISOString(), end: new Date(form.end).toISOString(),
      ...(form.title || form.description ? { title: form.title, description: form.description, location: form.location || null } : {}),
    }),
    onSuccess: (r) => { setResult(r); setError(null); },
    onError: (err) => { setResult(null); setError(errorText(err)); },
  });
  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setForm({ ...form, [k]: e.target.value });
  return (
    <LayoutStack space="related">
      {item.calendars && item.calendars.length > 0 && !item.connection?.connected && <p className="text-xs text-muted-foreground">Calendars checked: {item.calendars.join(', ')}</p>}
      <details className="scroll-mt-6 rounded-lg bg-surface-sunk/60 px-3 py-2 [&_input]:scroll-mb-32 [&_textarea]:scroll-mb-32" onToggle={e => {
        if (e.currentTarget.open) e.currentTarget.scrollIntoView({ block: 'start' });
      }}>
        <DisclosureSummary className="py-0" contentClassName="flex items-center gap-2"><CalendarCheck className="size-4" /> Check an event against the rules</DisclosureSummary>
        <form className="mt-3 space-y-2" onSubmit={(e) => { e.preventDefault(); check.mutate(); }}>
          <FieldStack><Label htmlFor="cal-title" className="text-xs">Title</Label><Input id="cal-title" placeholder="Security Install (UniFi) - Ari Shahdadi" value={form.title} onChange={set('title')} /></FieldStack>
          <FieldStack><Label htmlFor="cal-desc" className="text-xs">Description (type, name, phone)</Label><Textarea id="cal-desc" rows={3} placeholder={'Project\nAri Shahdadi\n(610) 555-0142'} value={form.description} onChange={set('description')} /></FieldStack>
          <FieldStack><Label htmlFor="cal-loc" className="text-xs">Address</Label><Input id="cal-loc" placeholder="43 Blue Stone Dr, Chadds Ford, PA 19317" value={form.location} onChange={set('location')} /></FieldStack>
          <h3 className="pt-2 text-sm font-medium">Event time</h3>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <FieldStack><Label htmlFor="cal-start" className="text-xs">Starts</Label><Input id="cal-start" type="datetime-local" required value={form.start} onChange={set('start')} data-testid="input-cal-start" /></FieldStack>
            <FieldStack><Label htmlFor="cal-end" className="text-xs">Ends</Label><Input id="cal-end" type="datetime-local" required value={form.end} onChange={set('end')} data-testid="input-cal-end" /></FieldStack>
          </div>
          <Button size="sm" type="submit" disabled={check.isPending} data-testid="button-cal-check">Check</Button>
        </form>
        {error && <p className="mt-2 text-destructive">{error}</p>}
        {result && (
          <div className="mt-3 space-y-1.5" data-testid="text-cal-result">
            {result.slot.free && (
              <p>{result.slot.source === 'google' ? 'No conflicts on the selected Google calendars.' : 'No conflicts in ProTech OS.'}</p>
            )}
            {result.slot.conflicts.map((c, index) => (
              <p key={index} className="text-destructive">Busy · {c.title} ({when(c.start)})</p>
            ))}
            {result.slot.note && <p className={result.slot.complete ? 'text-xs text-muted-foreground' : 'text-destructive'}>{result.slot.note}</p>}
            {result.rules && result.rules.ok && result.rules.warnings.length === 0 && <p>Follows the calendar rules.</p>}
            {result.rules?.errors.filter((e) => e.code !== 'overlap' && e.message !== result.slot.note).map((e) => <p key={e.code} className="text-destructive">{e.message}</p>)}
            {result.rules?.warnings.map((w) => <p key={w.code} className="text-muted-foreground">{w.message}</p>)}
          </div>
        )}
      </details>
    </LayoutStack>
  );
}

// ---------- Plaud recorder (consultations, docs/features/consultations.md CNS-001..CNS-006) ----------

function CallSetup({ missing }: { missing: boolean }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [url, setUrl] = useState('');
  const make = useMutation({
    mutationFn: () => post<{ secret: string }>(`${KEY}/justcall/secret`),
    onSuccess: ({ secret }) => {
      setUrl(`${window.location.origin}/api/webhooks/justcall/${secret}`);
      void qc.invalidateQueries({ queryKey: [KEY] });
    },
    onError: (err) => toast({ title: 'Address unavailable', description: errorText(err), variant: 'destructive' }),
  });
  return <>
    <p className="text-muted-foreground">Choose completed calls, missed calls, voicemail and AI reports. Unknown numbers go to <Link href="/crm/review" className="underline">review</Link>.</p>
    {url ? <>
      <CopyLine value={url} testId="justcall-address" />
      <p className="text-xs text-muted-foreground">Copy this private address now. It appears only once.</p>
      <Button size="sm" variant="outline" onClick={() => { setUrl(''); make.reset(); }}>Hide address</Button>
    </> : missing && <Button size="sm" variant="outline" disabled={make.isPending} onClick={() => make.mutate()}>Create JustCall address</Button>}
  </>;
}

function MeetingKey({ which, missing }: { which: 'api' | 'webhook'; missing: boolean }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [value, setValue] = useState('');
  const label = which === 'api' ? 'Fireflies API key' : 'Signing secret';
  const save = useMutation({
    mutationFn: () => put(`${KEY}/fireflies/keys/${which}`, { key: value.trim() }),
    onSuccess: () => { setValue(''); void qc.invalidateQueries({ queryKey: [KEY] }); toast({ title: label + ' saved' }); },
    onError: (err) => toast({ title: 'Not saved', description: errorText(err), variant: 'destructive' }),
  });
  const generate = async () => {
    const key = Array.from(crypto.getRandomValues(new Uint8Array(32)), b => b.toString(16).padStart(2, '0')).join('');
    try {
      await navigator.clipboard.writeText(key);
      setValue(key);
      toast({ title: 'Copied. Paste into Fireflies and save on both sides.' });
    } catch { toast({ title: 'Copy unavailable. Paste a shared secret into both services.', variant: 'destructive' }); }
  };
  return <details open={missing} className="space-y-2">
    <DisclosureSummary className="py-0">{label}{missing ? '' : ' · Configured'}</DisclosureSummary>
    <LayoutRow wrap={false}>
      <Input aria-label={label} type="password" autoComplete="off" className="min-w-0 flex-1" placeholder={missing ? 'Paste here' : 'Enter a replacement'} value={value} onChange={e => setValue(e.target.value)} />
      <Button size="sm" variant="outline" aria-label={'Save ' + label} disabled={save.isPending || !value.trim()} onClick={() => save.mutate()}>Save</Button>
    </LayoutRow>
    {which === 'webhook' && missing && <Button size="sm" variant="secondary" disabled={save.isPending || !!value} onClick={() => void generate()}>Generate and copy secret</Button>}
  </details>;
}

function CopyLine({ value, testId }: { value: string; testId?: string }) {
  const { toast } = useToast();
  return (
    <div className="flex items-start gap-2">
      <code className="block min-w-0 flex-1 break-all rounded bg-muted px-2 py-1 text-xs" data-testid={testId}>{value}</code>
      <Button size="sm" variant="outline" className="shrink-0 gap-1" onClick={async () => { try { await navigator.clipboard.writeText(value); toast({ title: 'Copied' }); } catch { toast({ title: 'Select the address to copy it manually.' }); } }}>
        <Copy className="size-3" /> Copy
      </Button>
    </div>
  );
}

function PlaudSection({ details }: { details: PlaudDetails }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const origin = typeof window !== 'undefined' ? window.location.origin : '';
  const [fresh, setFresh] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const make = useMutation({
    mutationFn: () => post<{ secret: string; zapierPath: string }>(`${KEY}/plaud/secret`),
    onSuccess: (r) => { setFresh(`${origin}${r.zapierPath}`); setConfirming(false); qc.invalidateQueries({ queryKey: [KEY] }); },
    onError: (err) => toast({ title: 'Not made', description: errorText(err), variant: 'destructive' }),
  });
  const s = details.webhookSecret;
  return (
    <LayoutStack>
      <div className="space-y-1.5 rounded-lg bg-surface-sunk/60 p-3" data-testid="section-plaud-webhook">
        <div className="font-medium">Webhook address for your Zapier Zap</div>
        {fresh ? (
          <>
            <CopyLine value={fresh} testId="text-plaud-webhook-url" />
            <p className="text-xs text-destructive">Copy it now: it is shown only once. Making a new one stops this one.</p>
          </>
        ) : s.set ? (
          <p className="text-muted-foreground">Made{s.updatedAt ? ` ${when(s.updatedAt)}` : ''}; it ends in …{s.hint}. Lost it? Make a new one and paste it in the Zap.</p>
        ) : (
          <p className="text-muted-foreground">No address yet. Make one, then paste it in your Zap’s “Webhooks by Zapier” step.</p>
        )}
        {s.set && !fresh && confirming ? (
          <LayoutRow>
            <span className="text-xs">The current address stops working.</span>
            <Button size="sm" variant="destructive" onClick={() => make.mutate()} disabled={make.isPending} data-testid="button-plaud-secret-confirm">Make a new address</Button>
            <Button size="sm" variant="ghost" onClick={() => setConfirming(false)}>Cancel</Button>
          </LayoutRow>
        ) : (
          <Button size="sm" variant={s.set ? 'outline' : 'default'} className="gap-1" onClick={() => (s.set ? setConfirming(true) : make.mutate())} disabled={make.isPending} data-testid="button-plaud-secret">
            <KeyRound className="size-3" /> {s.set ? 'Make a new address' : 'Make the webhook address'}
          </Button>
        )}
        <details className="text-xs text-muted-foreground">
          <DisclosureSummary className="py-0">Plaud’s own webhooks (later)</DisclosureSummary>
          <p className="mt-1">Address <code className="break-all">{origin}{details.signedPath}</code>, signed with the same secret (X-Signature).{' '}
            {s.signatureReady ? 'Ready.' : 'Needs DATA_ENCRYPTION_KEY set up before the address is made.'}</p>
        </details>
      </div>
      <KeyRow which="deepgram" label="Deepgram key (Photo dictation and consultation recordings)" envName="DEEPGRAM_API_KEY" state={details.deepgram} pastingEnabled={details.pastingEnabled} />
      <LayoutStack space="related" className="rounded-lg bg-surface-sunk/60 p-3">
        <h3 className="font-medium">Sales drafts · GPT-6.3 Astra</h3>
        <p className="text-xs text-muted-foreground">After a successful sample test, new PLAUD consultations and site visits with transcripts can become internal drafts. <strong>[Sales]</strong> marks a recording for drafting. <strong>[Client]</strong> keeps it as notes.</p>
        <KeyRow which="openai" label="OpenAI API key" state={details.openai ?? { source: null, hint: null }} pastingEnabled={details.pastingEnabled} />
        <p className="text-xs font-medium">{details.salesDrafts ? 'Sales drafts enabled' : 'Automatic drafting off'}</p>
        <ProposalPreferences details={details} />
        <DraftSample key={details.openai?.hint} enabled={details.openai?.source === 'pasted'} />
      </LayoutStack>
      <p className="text-muted-foreground">Review drafts and notes in <Link href="/proposals/consultations" className="underline">Proposals → Consultations</Link>. Nothing is sent to a client.</p>
    </LayoutStack>
  );
}

function ProposalPreferences({ details }: { details: PlaudDetails }) {
  const qc = useQueryClient();
  const [token, setToken] = useState('');
  const [pageId, setPageId] = useState('');
  const prefs = details.preferences;
  const path = KEY + '/plaud/preferences';
  const change = useMutation({
    mutationFn: async (remove: boolean) => {
      if (remove) await del(path);
      else await put(path, { token, pageId });
    },
    onSuccess: () => {
      setToken('');
      setPageId('');
      void qc.invalidateQueries({ queryKey: [KEY] });
    },
    retry: false,
  });
  return (
    <details className="space-y-2 border-t border-line pt-2 text-xs">
      <DisclosureSummary className="py-0">Product preferences · {prefs?.source === 'unavailable' ? 'Check connection' : prefs?.source ? 'Notion' : 'Built-in'}</DisclosureSummary>
      {prefs?.pageId && <a className="inline-block text-primary underline" href={'https://app.notion.com/p/' + prefs.pageId.replaceAll('-', '')} target="_blank" rel="noreferrer">Open product preferences in Notion</a>}
      <p className="text-muted-foreground">Each draft checks the approved product rules against the catalog. Share only the rules page with a read-only Notion connection.</p>
      {prefs?.source !== 'settings' && details.pastingEnabled && (
        <form className="grid min-w-0 gap-2" onSubmit={e => { e.preventDefault(); change.mutate(false); }}>
          <Input autoComplete="off" aria-label="Notion page ID" placeholder="Notion page ID" value={pageId} onChange={e => setPageId(e.target.value)} />
          <Input type="password" autoComplete="off" aria-label="Notion connection token" placeholder="Notion connection token" value={token} onChange={e => setToken(e.target.value)} />
          <LayoutRow>
            <Button size="sm" type="submit" disabled={!pageId.trim() || !token.trim() || change.isPending}>Verify and save</Button>
            {prefs?.source && <Button type="button" variant="ghost" size="sm" disabled={change.isPending} onClick={() => change.mutate(true)}>Use built-in rules</Button>}
          </LayoutRow>
          {change.isError && <p role="alert" className="text-destructive">{errorText(change.error)}</p>}
        </form>
      )}
    </details>
  );
}

function DraftSample({ enabled }: { enabled: boolean }) {
  const qc = useQueryClient();
  const sample = useMutation({
    onSuccess: () => { void qc.invalidateQueries({ queryKey: [KEY] }); },
    mutationFn: () => post<{ ok: boolean; passed: boolean; model: string; lines: number; questions: number }>(KEY + '/plaud/test-draft'),
    retry: false,
  });
  const result = sample.data;
  return (
    <div className="space-y-1.5 border-t border-line pt-2">
      <Button size="sm" type="button" variant="outline" disabled={!enabled || sample.isPending} onClick={() => sample.mutate()} data-testid="button-plaud-test-draft">
        {sample.isPending ? 'Testing…' : 'Test sample'}
      </Button>
      <p className="text-xs text-muted-foreground">Sends one fictional transcript to OpenAI. Uses a small amount of API credit. No client data is sent.</p>
      <div role="status" className="break-words text-xs" data-testid="result-plaud-test-draft">
        {sample.isError ? <span className="text-destructive">Sample failed. {errorText(sample.error)}</span> : result && (
          <span className={result.ok && result.passed ? 'text-muted-foreground' : 'text-destructive'}>
            {result.ok && result.passed ? 'Sample passed' : 'Sample failed'} · {result.model} · {result.lines} line {result.lines === 1 ? 'item' : 'items'} · {result.questions} {result.questions === 1 ? 'question' : 'questions'}
          </span>
        )}
      </div>
    </div>
  );
}

function KeyRow({ which, label, envName, state, pastingEnabled }: { which: 'deepgram' | 'openai'; label: string; envName?: string; state: KeyState; pastingEnabled: boolean }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [value, setValue] = useState('');
  const save = useMutation({
    mutationFn: () => put(`${KEY}/plaud/keys/${which}`, { key: value }),
    onSuccess: () => { setValue(''); toast({ title: 'Key saved' }); qc.invalidateQueries({ queryKey: [KEY] }); },
    onError: (err) => toast({ title: 'Not saved', description: errorText(err), variant: 'destructive' }),
  });
  const remove = useMutation({
    mutationFn: () => del(`${KEY}/plaud/keys/${which}`),
    onSuccess: () => qc.invalidateQueries({ queryKey: [KEY] }),
    onError: (err) => toast({ title: 'Key not removed', description: errorText(err), variant: 'destructive' }),
  });
  return (
    <div className="space-y-1.5" data-testid={`section-plaud-key-${which}`}>
      <div className="text-xs font-medium">{label}</div>
      <p className="text-xs text-muted-foreground" data-testid={`text-plaud-key-${which}`}>
        {state.source === 'settings' && envName ? `Set in the settings (${envName}).` : state.source === 'pasted' ? `Pasted here, ends in …${state.hint}.` : 'Not set.'}
      </p>
      {state.source !== 'settings' && (pastingEnabled ? (
        <form className="flex flex-wrap gap-2" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
          <Input type="password" autoComplete="off" className="min-w-0 flex-1" placeholder={state.source ? 'Paste a new key to replace it' : 'Paste the key'} value={value} onChange={(e) => setValue(e.target.value)} aria-label={label} data-testid={`input-plaud-key-${which}`} />
          <Button size="sm" type="submit" disabled={!value.trim() || save.isPending}>Save</Button>
          {state.source === 'pasted' && <Button size="sm" variant="ghost" type="button" onClick={() => remove.mutate()} disabled={remove.isPending}>Remove</Button>}
        </form>
      ) : (
        <p className="text-xs text-muted-foreground">Secure key storage needs to be configured first.{envName && <> You can also set {envName} on the server.</>}</p>
      ))}
    </div>
  );
}
