// Admin → Integrations (plan 5.12; docs/features/integrations.md INTG-001..INTG-005): JustCall, Fireflies, Google
// Calendar and Slack. Each shows whether it is connected (keys in the environment + its switch on), its on/off
// switch (default off), what it received or sent last, and its own settings (Slack channels, the calendar check).
import { useState } from 'react';
import { Link } from 'wouter';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CalendarCheck, CheckCircle2, CircleAlert, CirclePause } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { useToast } from '@/hooks/use-toast';
import { ApiError, patch, post } from '@/lib/api';
import { PageHeader } from '../main';
import { AdminNav } from './nav';

interface EventRow { id: string; kind: string; status: string; summary: string; createdAt: string }
interface Integration {
  key: 'justcall' | 'fireflies' | 'google_calendar' | 'slack';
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
}
interface ListResponse { items: Integration[]; slackKinds: Array<{ key: string; label: string }> }

const KEY = '/api/admin/integrations';
const errorText = (err: unknown) => (err instanceof ApiError ? err.message : 'Something went wrong.');
const when = (iso: string) => new Date(iso).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });
const STATUS_WORDS: Record<string, string> = {
  filed: 'Filed', review: 'To review', ignored: 'Ignored', held: 'Held', sent: 'Sent', error: 'Problem', processing: 'Working',
};

export function IntegrationsPage() {
  const { data } = useQuery<ListResponse>({ queryKey: [KEY] });
  return (
    <>
    <AdminNav />
    <div className="mx-auto max-w-6xl">
      <PageHeader
        title="Integrations"
        description="Phone, meetings, calendar and Slack. Each stays off until its keys are added in the settings and you switch it on. Nothing is sent anywhere unless sending (OUTBOUND_ENABLED) is on too."
      />
      <div className="grid gap-4 lg:grid-cols-2">
        {(data?.items ?? []).map((i) => <IntegrationCard key={i.key} item={i} slackKinds={data!.slackKinds} />)}
      </div>
    </div>
    </>
  );
}

function StatusBadge({ status }: { status: Integration['status'] }) {
  if (status.state === 'connected') {
    return <Badge className="gap-1" data-testid="badge-status"><CheckCircle2 className="size-3" /> Connected</Badge>;
  }
  return <Badge variant="outline" className="gap-1" data-testid="badge-status"><CirclePause className="size-3" /> Off</Badge>;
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
    <Card data-testid={`card-integration-${item.key}`}>
      <CardHeader className="pb-3">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <CardTitle className="flex flex-wrap items-center gap-2 text-base">{item.name} <StatusBadge status={item.status} /></CardTitle>
            <CardDescription className="mt-1">{item.description}</CardDescription>
          </div>
          <div className="flex shrink-0 items-center gap-2 pt-0.5">
            <Label htmlFor={`switch-${item.key}`} className="text-sm text-muted-foreground">{item.enabled ? 'On' : 'Off'}</Label>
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
      </CardHeader>
      <CardContent className="space-y-3 text-sm">
        <p className={`flex gap-2 ${item.status.state === 'needs_keys' ? 'text-destructive' : ''}`} data-testid={`text-status-${item.key}`}>
          {item.status.state === 'connected' ? <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-primary" /> : <CircleAlert className="mt-0.5 size-4 shrink-0" />}
          <span>{item.status.label}</span>
        </p>
        {item.status.sendingHeld && (
          <p className="text-muted-foreground" data-testid={`text-held-${item.key}`}>Sending is off (OUTBOUND_ENABLED), so messages and calendar changes are held in ProTech OS and not sent.</p>
        )}
        {item.webhookPath && (
          <div>
            <div className="text-xs text-muted-foreground">Webhook address to paste in {item.name}</div>
            <code className="block break-all rounded bg-muted px-2 py-1 text-xs">{`${typeof window !== 'undefined' ? window.location.origin : ''}${item.webhookPath}`}</code>
          </div>
        )}
        {item.key === 'justcall' && (
          <p className="text-muted-foreground">Calls and texts from numbers no customer has wait on the <Link href="/crm/d-tools" className="underline">review list</Link>. Business texts are sent only through <Link href="/auto-sms" className="underline">Auto SMS</Link>.</p>
        )}
        {item.key === 'fireflies' && (
          <p className="text-muted-foreground">Meetings with no clear customer wait on the <Link href="/crm/d-tools" className="underline">review list</Link>. Action items stay on the meeting note until the approvals inbox is ready.</p>
        )}
        {item.key === 'google_calendar' && <CalendarSection item={item} />}
        {item.key === 'slack' && <SlackSection item={item} kinds={slackKinds} />}
        <LastEvents item={item} />
      </CardContent>
    </Card>
  );
}

function LastEvents({ item }: { item: Integration }) {
  const [open, setOpen] = useState(false);
  const last = item.lastEvent;
  return (
    <div className="border-t pt-3">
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
              <Badge variant={e.status === 'error' ? 'destructive' : 'outline'}>{STATUS_WORDS[e.status] ?? e.status}</Badge>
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
      <div className="grid gap-2 sm:grid-cols-2">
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
      {item.calendars && item.calendars.length > 0 && <p className="text-xs text-muted-foreground">Calendars checked: {item.calendars.join(', ')}</p>}
      <details className="rounded-md border px-3 py-2">
        <summary className="flex cursor-pointer items-center gap-2 font-medium"><CalendarCheck className="size-4" /> Check an event against the rules</summary>
        <form className="mt-3 space-y-2" onSubmit={(e) => { e.preventDefault(); check.mutate(); }}>
          <div className="space-y-1"><Label htmlFor="cal-title" className="text-xs">Title</Label><Input id="cal-title" placeholder="Security Install (UniFi) - Ari Shahdadi" value={form.title} onChange={set('title')} /></div>
          <div className="space-y-1"><Label htmlFor="cal-desc" className="text-xs">Description (type, name, phone)</Label><Textarea id="cal-desc" rows={3} placeholder={'Project\nAri Shahdadi\n(610) 555-0142'} value={form.description} onChange={set('description')} /></div>
          <div className="space-y-1"><Label htmlFor="cal-loc" className="text-xs">Address</Label><Input id="cal-loc" placeholder="43 Blue Stone Dr, Chadds Ford, PA 19317" value={form.location} onChange={set('location')} /></div>
          <div className="grid gap-2 sm:grid-cols-2">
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
