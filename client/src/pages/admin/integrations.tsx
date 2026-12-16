// Admin → Integrations (plan 5.12; docs/features/integrations.md INTG-001..INTG-005): JustCall, Fireflies, Google
// Calendar and Slack. Each shows whether it is connected (keys in the environment + its switch on), its on/off
// switch (default off), what it received or sent last, and its own settings (Slack channels, the calendar check).
// Google Calendar also has the one admin connection (D-44): Connect, the calendar picker and Disconnect.
import { useState } from 'react';
import { Link } from 'wouter';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CalendarCheck, CheckCircle2, CircleAlert, CirclePause, Copy, KeyRound } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { useToast } from '@/hooks/use-toast';
import { ApiError, del, patch, post, put } from '@/lib/api';
import { PageHeader } from '../main';
import { AdminNav, useSettingsOrder } from './nav';
import { ClientPortalCard } from './client-portal-card';
import { CompanyCamCard } from './companycam-card';
import { GoogleCalendarConnectionSection, type CalendarConnection } from './google-calendar-section';
import { Tag } from '../clean-kit';

interface EventRow { id: string; kind: string; status: string; summary: string; createdAt: string }
interface KeyState { source: 'settings' | 'pasted' | null; hint: string | null }
interface PlaudDetails {
  webhookSecret: { set: boolean; hint: string | null; signatureReady: boolean; updatedAt: string | null };
  zapierPath: string;
  signedPath: string;
  deepgram: KeyState;
  claude: KeyState;
  model: string;
  effort: string;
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

export function IntegrationsPage() {
  const { data, isLoading, isError } = useQuery<ListResponse>({ queryKey: [KEY] });
  const order = useSettingsOrder();
  const providers = data?.items.find((item) => item.key === 'plaud')?.plaud;
  const cards = [
    ...(data?.items.map((item) => <IntegrationCard key={item.key} item={item} slackKinds={data.slackKinds} />) ?? []),
    ...(providers ? [<SharedAiCard key="ai" details={providers} />] : []),
    <ClientPortalCard key="client-portal" />,
    <CompanyCamCard key="companycam" />,
  ];
  return (
    <>
    <AdminNav />
    <div className="mx-auto max-w-6xl">
      <PageHeader
        title="Integrations"
        description="Shared connections for the team. Each service has its own access and delivery rules."
      />
      <Link href="/admin/health" className="mb-3 inline-flex min-h-10 items-center text-sm font-medium text-brand-ink">View Integration Health →</Link>
      {isLoading && <p className="mb-3 text-sm text-muted-foreground">Checking connections…</p>}
      {isError && <p role="alert" className="mb-3 text-sm text-destructive">Some connection details could not be loaded.</p>}
      <div className="grid grid-cols-1 items-start gap-3 lg:grid-cols-2">
        {cards.sort((a, b) => order(String(a.key), String(b.key)))}
      </div>
    </div>
    </>
  );
}

function SharedAiCard({ details }: { details: PlaudDetails }) {
  const configured = !!details.claude.source;
  return (
    <section className="min-w-0 space-y-3 rounded-xl bg-surface px-4 py-3 text-sm ring-1 ring-line/70" data-testid="card-shared-ai">
      <h2 className="text-[15px] font-semibold">Shared AI services</h2>
      <div className="space-y-2">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-medium">Claude</span>
          <Tag tone={configured ? 'good' : 'warn'}>{configured ? 'Key configured' : 'Key missing'}</Tag>
        </div>
        <p className="text-muted-foreground">Consultation drafts, project checklists and parking ticket reading share this key. Each feature also has its own requirements.</p>
        <p className="break-words text-xs text-muted-foreground">Model · {details.model}</p>
      </div>
      <div className="space-y-2">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-medium">Deepgram</span>
          <Tag tone={details.deepgram.source ? 'good' : 'warn'}>{details.deepgram.source ? 'Key configured' : 'Key missing'}</Tag>
        </div>
        <p className="text-muted-foreground">Transcribes consultation recordings that arrive without a transcript.</p>
      </div>
      <p className="text-xs text-muted-foreground">This shows saved configuration. Studio checks its own provider separately.</p>
      <Link className="inline-flex min-h-10 items-center font-medium text-primary" href="/admin/integrations?section=plaud">Manage provider keys in Plaud →</Link>
    </section>
  );
}

function CalendarAccess({ item }: { item: Integration }) {
  const count = item.calendars?.length ?? 0;
  const oauth = item.connection?.connected;
  const writes = !item.enabled ? 'Off in Integrations'
    : !count ? 'No available calendar'
    : oauth && !item.connection?.canWrite ? 'Read-only Google access'
    : !item.status.outboundEnabled ? 'Outbound sending is off'
    : 'Enabled for the default calendar';
  return (
    <div className="space-y-1 rounded-lg bg-surface-sunk/60 p-3 text-[13px]" data-testid="calendar-access">
      <p><strong>Read</strong> · {count} {count === 1 ? 'calendar' : 'calendars'} available to Auto SMS, Time Clock, Projects and conflict checks.</p>
      <p><strong>Write</strong> · {writes}</p>
      <p className="text-xs text-muted-foreground">
        {oauth ? 'The switch controls event writes. Your Google connection can still read selected calendars while it is off.' : 'The switch controls both reads and writes for a service account.'}
        {' '}Package Track uses a separate mailbox connection.
      </p>
    </div>
  );
}

function StatusBadge({ status }: { status: Integration['status'] }) {
  if (status.state === 'connected') {
    return <Tag tone="good" data-testid="badge-status"><CheckCircle2 className="size-3" /> Connected</Tag>;
  }
  if (status.state === 'needs_keys') return <Tag tone="warn" data-testid="badge-status">Setup needed</Tag>;
  return <Tag data-testid="badge-status"><CirclePause className="size-3" /> Off</Tag>;
}

function IntegrationCard({ item, slackKinds }: { item: Integration; slackKinds: ListResponse['slackKinds'] }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const toggle = useMutation({
    mutationFn: (enabled: boolean) => patch(`${KEY}/${item.key}`, { enabled }),
    onSuccess: () => qc.invalidateQueries({ queryKey: [KEY] }),
    onError: (err) => toast({ title: 'Not saved', description: errorText(err), variant: 'destructive' }),
  });
  return (
    <section className="min-w-0 overflow-hidden rounded-xl bg-surface ring-1 ring-line/70" data-testid={`card-integration-${item.key}`}>
      <div className="px-4 pb-2 pt-3">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h2 className="flex flex-wrap items-center gap-1.5 text-[15px] font-semibold leading-5">{item.name} <StatusBadge status={item.status} /></h2>
            <p className="mt-0.5 text-[13px] text-muted-foreground">{item.description}</p>
          </div>
          <div className="flex shrink-0 items-center gap-2 pt-0.5">
            <Label htmlFor={`switch-${item.key}`} className="text-[13px] text-muted-foreground">{item.enabled ? 'On' : 'Off'}</Label>
            <Switch
              id={`switch-${item.key}`}
              checked={item.enabled}
              disabled={toggle.isPending}
              onCheckedChange={(v) => toggle.mutate(v)}
              aria-label={`${item.name} on or off`}
              data-testid={`switch-${item.key}`}
            />
          </div>
        </div>
      </div>
      <div className="px-4 pb-3 space-y-3 text-sm">
        <p className={`flex gap-2 ${item.status.state === 'needs_keys' ? 'text-destructive' : ''}`} data-testid={`text-status-${item.key}`}>
          {item.status.state === 'connected' ? <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-primary" /> : <CircleAlert className="mt-0.5 size-4 shrink-0" />}
          <span className="min-w-0 [overflow-wrap:anywhere]">{item.key === 'google_calendar' && item.connection?.connected
            ? `Connected as ${item.connection.email}`
            : item.status.label}</span>
        </p>
        {item.key === 'google_calendar' && <CalendarAccess item={item} />}
        {item.status.sendingHeld && item.key !== 'google_calendar' && (
          <p className="text-muted-foreground" data-testid={`text-held-${item.key}`}>Outbound sending is off. ProTech OS holds outgoing messages.</p>
        )}
        {item.webhookPath && (
          <div>
            <div className="text-xs text-muted-foreground">Webhook address to paste in {item.name}</div>
            <code className="block break-all rounded bg-muted px-2 py-1 text-xs">{`${typeof window !== 'undefined' ? window.location.origin : ''}${item.webhookPath}`}</code>
          </div>
        )}
        {item.key === 'justcall' && (
          <p className="text-muted-foreground">Calls and texts from numbers no customer has wait on the <Link href="/crm/review" className="underline">review list</Link>. Business texts are sent only through <Link href="/auto-sms" className="underline">Auto SMS</Link>.</p>
        )}
        {item.key === 'fireflies' && (
          <p className="text-muted-foreground">Meetings with no clear customer wait on the <Link href="/crm/review" className="underline">review list</Link>. ProTech OS also posts meeting action items to the <Link href="/inbox" className="underline">Inbox</Link> for review.</p>
        )}
        {item.key === 'google_calendar' && item.connection && <GoogleCalendarConnectionSection connection={item.connection} />}
        {item.key === 'google_calendar' && <CalendarSection item={item} />}
        {item.key === 'slack' && <SlackSection item={item} kinds={slackKinds} />}
        {item.key === 'plaud' && item.plaud && <PlaudSection details={item.plaud} />}
        <LastEvents item={item} />
      </div>
    </section>
  );
}

function LastEvents({ item }: { item: Integration }) {
  const [open, setOpen] = useState(false);
  const last = item.lastEvent;
  return (
    <div className="-mx-4 border-t border-line px-4 pt-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0" data-testid={`text-last-event-${item.key}`}>
          <span className="text-xs text-muted-foreground">Last event: </span>
          {last ? <span>{last.summary} <span className="text-xs text-muted-foreground">· {when(last.createdAt)}</span></span> : <span className="text-muted-foreground">Nothing yet</span>}
        </div>
        {item.recentEvents.length > 1 && (
          <Button variant="ghost" size="sm" onClick={() => setOpen(!open)}>{open ? 'Hide' : `Recent (${item.counts.last30} in 30 days)`}</Button>
        )}
      </div>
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
    <div className="space-y-2">
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        {kinds.map((k) => (
          <div key={k.key} className="space-y-1">
            <Label htmlFor={`slack-${k.key}`} className="text-xs">{k.label}</Label>
            <Input id={`slack-${k.key}`} placeholder="#channel" value={channels[k.key] ?? ''} onChange={(e) => setChannels({ ...channels, [k.key]: e.target.value })} data-testid={`input-slack-${k.key}`} />
          </div>
        ))}
      </div>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" onClick={() => save.mutate()} disabled={save.isPending} data-testid="button-save-slack">Save channels</Button>
        <Button size="sm" variant="outline" onClick={() => test.mutate()} disabled={test.isPending} data-testid="button-test-slack">Send a test</Button>
      </div>
    </div>
  );
}

interface CheckResult {
  slot: { source: 'google' | 'protech_os'; free: boolean; conflicts: Array<{ title: string; start: string; end: string }>; note?: string };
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
    <div className="space-y-2">
      {item.calendars && item.calendars.length > 0 && !item.connection?.connected && <p className="text-xs text-muted-foreground">Calendars checked: {item.calendars.join(', ')}</p>}
      <details className="scroll-mt-20 rounded-lg bg-surface-sunk/60 px-3 py-2 [&_input]:scroll-mb-32 [&_textarea]:scroll-mb-32" onToggle={e => {
        if (e.currentTarget.open) e.currentTarget.scrollIntoView({ block: 'start' });
      }}>
        <summary className="flex cursor-pointer items-center gap-2 font-medium"><CalendarCheck className="size-4" /> Check an event against the rules</summary>
        <form className="mt-3 space-y-2" onSubmit={(e) => { e.preventDefault(); check.mutate(); }}>
          <div className="space-y-1"><Label htmlFor="cal-title" className="text-xs">Title</Label><Input id="cal-title" placeholder="Security Install (UniFi) - Ari Shahdadi" value={form.title} onChange={set('title')} /></div>
          <div className="space-y-1"><Label htmlFor="cal-desc" className="text-xs">Description (type, name, phone)</Label><Textarea id="cal-desc" rows={3} placeholder={'Project\nAri Shahdadi\n(610) 555-0142'} value={form.description} onChange={set('description')} /></div>
          <div className="space-y-1"><Label htmlFor="cal-loc" className="text-xs">Address</Label><Input id="cal-loc" placeholder="43 Blue Stone Dr, Chadds Ford, PA 19317" value={form.location} onChange={set('location')} /></div>
          <h3 className="pt-2 text-sm font-medium">Event time</h3>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <div className="space-y-1"><Label htmlFor="cal-start" className="text-xs">Starts</Label><Input id="cal-start" type="datetime-local" required value={form.start} onChange={set('start')} data-testid="input-cal-start" /></div>
            <div className="space-y-1"><Label htmlFor="cal-end" className="text-xs">Ends</Label><Input id="cal-end" type="datetime-local" required value={form.end} onChange={set('end')} data-testid="input-cal-end" /></div>
          </div>
          <Button size="sm" type="submit" disabled={check.isPending} data-testid="button-cal-check">Check</Button>
        </form>
        {error && <p className="mt-2 text-destructive">{error}</p>}
        {result && (
          <div className="mt-3 space-y-1.5" data-testid="text-cal-result">
            <p className={result.slot.free ? '' : 'text-destructive'}>
              {result.slot.free ? 'The time is free.' : `Busy: ${result.slot.conflicts.map((c) => `${c.title} (${when(c.start)})`).join('; ')}`}
            </p>
            {result.slot.note && <p className="text-xs text-muted-foreground">{result.slot.note}</p>}
            {result.rules && result.rules.ok && result.rules.warnings.length === 0 && <p>Follows the calendar rules.</p>}
            {result.rules?.errors.filter((e) => e.code !== 'overlap').map((e) => <p key={e.code} className="text-destructive">{e.message}</p>)}
            {result.rules?.warnings.map((w) => <p key={w.code} className="text-muted-foreground">{w.message}</p>)}
          </div>
        )}
      </details>
    </div>
  );
}

// ---------- Plaud recorder (consultations, docs/features/consultations.md CNS-001..CNS-006) ----------

function CopyLine({ value, testId }: { value: string; testId?: string }) {
  const { toast } = useToast();
  return (
    <div className="flex items-start gap-2">
      <code className="block min-w-0 flex-1 break-all rounded bg-muted px-2 py-1 text-xs" data-testid={testId}>{value}</code>
      <Button size="sm" variant="outline" className="shrink-0 gap-1" onClick={() => { void navigator.clipboard?.writeText(value); toast({ title: 'Copied' }); }}>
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
    <div className="space-y-3">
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
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs">The current address stops working.</span>
            <Button size="sm" variant="destructive" onClick={() => make.mutate()} disabled={make.isPending} data-testid="button-plaud-secret-confirm">Make a new address</Button>
            <Button size="sm" variant="ghost" onClick={() => setConfirming(false)}>Cancel</Button>
          </div>
        ) : (
          <Button size="sm" variant={s.set ? 'outline' : 'default'} className="gap-1" onClick={() => (s.set ? setConfirming(true) : make.mutate())} disabled={make.isPending} data-testid="button-plaud-secret">
            <KeyRound className="size-3" /> {s.set ? 'Make a new address' : 'Make the webhook address'}
          </Button>
        )}
        <details className="text-xs text-muted-foreground">
          <summary className="cursor-pointer">Plaud’s own webhooks (later)</summary>
          <p className="mt-1">Address <code className="break-all">{origin}{details.signedPath}</code>, signed with the same secret (X-Signature).{' '}
            {s.signatureReady ? 'Ready.' : 'Needs DATA_ENCRYPTION_KEY set up before the address is made.'}</p>
        </details>
      </div>
      <KeyRow which="deepgram" label="Deepgram key (transcribes recordings that come without a transcript)" envName="DEEPGRAM_API_KEY" state={details.deepgram} pastingEnabled={details.pastingEnabled} />
      <p className="text-xs text-muted-foreground">Replacing or removing the shared Claude key can affect Projects and Parking Tickets as well as consultations.</p>
      <KeyRow which="claude" label="Shared Claude key" envName="ANTHROPIC_API_KEY" state={details.claude} pastingEnabled={details.pastingEnabled} />
      <p className="text-muted-foreground">Drafts appear in <Link href="/proposals/consultations" className="underline">Proposals → Consultations</Link> and in your inbox. Nothing is sent to a client.</p>
    </div>
  );
}

function KeyRow({ which, label, envName, state, pastingEnabled }: { which: 'deepgram' | 'claude'; label: string; envName: string; state: KeyState; pastingEnabled: boolean }) {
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
  });
  return (
    <div className="space-y-1.5" data-testid={`section-plaud-key-${which}`}>
      <div className="text-xs font-medium">{label}</div>
      <p className="text-xs text-muted-foreground" data-testid={`text-plaud-key-${which}`}>
        {state.source === 'settings' ? `Set in the settings (${envName}).` : state.source === 'pasted' ? `Pasted here, ends in …${state.hint}.` : 'Not set.'}
      </p>
      {state.source !== 'settings' && (pastingEnabled ? (
        <form className="flex flex-wrap gap-2" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
          <Input type="password" autoComplete="off" className="min-w-0 flex-1" placeholder={state.source ? 'Paste a new key to replace it' : 'Paste the key'} value={value} onChange={(e) => setValue(e.target.value)} aria-label={label} data-testid={`input-plaud-key-${which}`} />
          <Button size="sm" type="submit" disabled={!value.trim() || save.isPending}>Save</Button>
          {state.source === 'pasted' && <Button size="sm" variant="ghost" type="button" onClick={() => remove.mutate()} disabled={remove.isPending}>Remove</Button>}
        </form>
      ) : (
        <p className="text-xs text-muted-foreground">Pasting keys here needs DATA_ENCRYPTION_KEY in the settings; until then add {envName} there.</p>
      ))}
    </div>
  );
}
