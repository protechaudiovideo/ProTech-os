import { isIPhoneApp } from '@/lib/iphone-app';
import { LayoutRow } from '@/components/ui/layout-stack';
import { LoadError } from '@/components/load-error';
import { useEffect, useState } from 'react';
import { Link } from 'wouter';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { BellRing, Smartphone } from 'lucide-react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { useToast } from '@/hooks/use-toast';
import { useAuth } from '@/hooks/use-auth';
import { ApiError, get, post, put } from '@/lib/api';
import { newPasswordProps, passwordHint } from '@/lib/password';
import { Switch } from '@/components/ui/switch';
import type { NotificationPreferenceView } from '@shared/notifications';
import { disablePush, enablePush, pushStatus, type PushStatus } from '@/lib/push';
import type { ModuleWithLevel } from '@/lib/types';
import type { Notification } from '@shared/schema';
import { getModule } from '@shared/modules';
import { ModuleIcon } from '@/shell/ModuleIcon';
import { MODULE_HOME } from '@/lib/module-home';
import { navModules } from '@/lib/module-nav';
import { PageHeader } from '@/components/page-chrome';
import { TodaySection } from './today';
import { Group } from './grouped';

const LEVEL_LABEL = { view: 'View', edit: 'Edit', manage: 'Manage', none: '' } as const;

// The shared page title lives in components/page-chrome; re-exported here for the pages that import it from main.
export { PageHeader } from '@/components/page-chrome';

/** Home is "Today" (plan 5.2): the person's cards, then every app they can open in a compact grid. */
export function HomePage() {
  return (
    <div className="mx-auto max-w-6xl">
      <TodaySection />
      <AllApps />
    </div>
  );
}

function AllApps() {
  const { data: allModules = [], isLoading, error, refetch } = useQuery<ModuleWithLevel[]>({ queryKey: ['/api/modules'] });
  const modules = navModules(allModules); // Origin and KGEAR: one "Speaker & Amp Calculator" card
  return (
    <details open className="mt-6">
      <summary id="all-apps" className="min-h-11 cursor-pointer px-1 py-3 text-small font-semibold text-ink-muted">All Apps {modules.length > 0 && <span className="ml-1">{modules.length}</span>}</summary>
      {error ? <LoadError label="apps" error={error} retry={() => void refetch()} /> : isLoading ? null : modules.length === 0 ? (
        <p className="rounded-xl border border-line bg-surface px-4 py-3 text-center text-small text-ink-muted">You don’t have access to any modules yet. Ask an admin.</p>
      ) : (
        <div data-glass-off="" className="grid grid-cols-2 gap-px overflow-hidden rounded-xl border border-line bg-line sm:grid-cols-3 lg:grid-cols-4" data-testid="grid-modules">
          {modules.map((m) => (
            <Link
              key={m.key}
              href={MODULE_HOME[m.key]?.href ?? `/m/${m.key}`}
              className="flex min-h-11 min-w-0 items-center gap-2.5 bg-surface px-3 py-2 hover:bg-surface-sunk/60 active:bg-surface-sunk"
              title={`${m.description} (${LEVEL_LABEL[m.level]})`}
              data-testid={`card-module-${m.key}`}
            >
              <span className="flex size-7 shrink-0 items-center justify-center rounded-lg bg-brand-soft text-brand-ink"><ModuleIcon name={m.icon} className="size-4" /></span>
              <span className="min-w-0 break-words text-[14px] font-medium leading-[18px] text-ink">{m.name}</span>
            </Link>
          ))}
          {/* Fills the last row's gap so the hairline grid stays even. */}
          {modules.length % 2 === 1 && <span aria-hidden className="bg-surface sm:hidden" />}
        </div>
      )}
    </details>
  );
}

/** Until a module is moved in (Phases 2–5), its page says when it arrives. */
export function ModulePage({ moduleKey }: { moduleKey: string }) {
  const { user } = useAuth();
  const m = getModule(moduleKey);
  if (!m || !user || (user.access[moduleKey] ?? 'none') === 'none') return <NotFoundPage />;
  return (
    <div className="mx-auto max-w-3xl">
      <PageHeader title={m.name} description={m.description} />
      <Card>
        <CardContent className="flex items-center gap-4 py-8">
          <span className="flex size-12 shrink-0 items-center justify-center rounded-md bg-accent text-accent-foreground"><ModuleIcon name={m.icon} className="size-6" /></span>
          <div className="text-sm">
            <p className="font-medium" data-testid="text-module-status">This module arrives in Phase {m.phase}.</p>
            <p className="text-muted-foreground">{m.source ? `It brings over ${m.source} with every feature on its feature list.` : 'It is new in ProTech OS.'} Your access: {LEVEL_LABEL[user.access[moduleKey]!]}.</p>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}

export function NotificationsPage() {
  // The iPhone shell supports the notification feed but has no native push bridge.
  const inAppOnly = isIPhoneApp();
  const qc = useQueryClient();
  const { data, error, refetch } = useQuery<{ items: Notification[]; unread: number }>({ queryKey: ['/api/notifications'] });
  const refresh = () => qc.invalidateQueries({ queryKey: ['/api/notifications'] });
  const readAll = useMutation({ mutationFn: () => post('/api/notifications/read-all'), onSuccess: refresh });
  const items = data?.items ?? [];
  return (
    <div className="mx-auto max-w-3xl [&>*+*]:mt-5">
      <PageHeader
        className="mb-0"
        title="Notifications"
        actions={data?.unread ? <Button size="sm" variant="outline" onClick={() => readAll.mutate()} data-testid="button-read-all">Mark all read</Button> : null}
      />
      {!inAppOnly && <PushCard />}
      <PreferencesCard inAppOnly={inAppOnly} />
      <Group>
        {error ? <LoadError label="notifications" error={error} retry={() => void refetch()} /> : data && items.length === 0 && <p className="px-4 py-6 text-center text-small text-ink-muted">Nothing yet.</p>}
        {items.map((n) => {
          // Compact delivery alerts already include the delivery time. Keep the sent time on older notices.
          const delivery = n.module === 'protrack' && (
            n.title === '📦 Package Tracking - Delivered' ||
            n.title.startsWith('Package Tracking') ||
            n.title.startsWith('📦 Delivered - ')
          );
          return (
            <div key={n.id} className="flex items-start gap-3 px-4 py-3" data-testid={`row-notification-${n.id}`}>
              <span className={`mt-[7px] size-2 shrink-0 rounded-full ${n.readAt ? 'bg-transparent' : 'bg-brand'}`} />
              <div className="min-w-0 flex-1">
                <p className="break-words text-[15px] font-medium leading-[22px] text-ink">{n.title}</p>
                {n.body && <p className={delivery ? 'whitespace-pre-line break-words text-small text-ink' : 'break-words text-small text-ink'}>{n.body}</p>}
                {!delivery && <p className="mt-0.5 text-[12px] leading-4 text-ink-muted">{getModule(n.module)?.name ?? 'ProTech OS'} · {new Date(n.createdAt).toLocaleString()}</p>}
              </div>
              {n.url && (
                <Button variant="ghost" size="sm" tone="brand" className="-mr-2 shrink-0" asChild onClick={() => !n.readAt && post(`/api/notifications/${n.id}/read`).then(refresh)}>
                  <Link href={n.url}>Open</Link>
                </Button>
              )}
            </div>
          );
        })}
      </Group>
    </div>
  );
}

/** What to tell me (TOD-031): per category, in the app and on the phone. */
function PreferencesCard({ inAppOnly }: { inAppOnly: boolean }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const { data, error, refetch } = useQuery<{ categories: NotificationPreferenceView[] }>({ queryKey: ['/api/notifications/preferences'] });
  const save = useMutation({
    mutationFn: (body: { category: string; inApp?: boolean; push?: boolean }) => put<{ categories: NotificationPreferenceView[] }>('/api/notifications/preferences', body),
    onSuccess: (res) => qc.setQueryData(['/api/notifications/preferences'], res),
    onError: (err) => toast({ title: 'Not saved', description: (err as Error).message, variant: 'destructive' }),
  });
  if (error && !data) return <LoadError label="notification preferences" error={error} retry={() => void refetch()} />;
  if (!data?.categories.length) return null;
  return (
    <section data-testid="card-notification-preferences">
      <div className="px-1 pb-1.5">
        <h2 className="text-small font-semibold text-ink-muted">What to tell me</h2>
        <p className="text-[12px] leading-4 text-ink-muted">
          {inAppOnly
            ? 'Choose which alerts appear in the app. This version doesn’t send Lock Screen notifications.'
            : 'Choose your alerts here. Phone alerts also need push enabled on this device. Company rules determine which events generate alerts.'}
        </p>
      </div>
      <div data-glass-off="" className="divide-y divide-line overflow-hidden rounded-xl border border-line bg-surface">
        {data.categories.map((c) => (
          <div key={c.category} className="flex flex-wrap items-center gap-x-4 gap-y-1.5 px-4 py-2.5" data-testid={`row-pref-${c.category}`}>
            <div className={inAppOnly ? "min-w-0 flex-1" : "min-w-0 flex-1 basis-48"}>
              <p id={`pref-category-${c.category}`} className="text-[15px] font-medium leading-5 text-ink">{c.label}</p>
              <p className="text-[12px] leading-4 text-ink-muted">{c.description}</p>
            </div>
            <LayoutRow space="section" wrap={false}>
              <label className="flex items-center gap-2 text-small text-ink">
                <Switch aria-labelledby={`pref-category-${c.category} pref-app-${c.category}`} checked={c.inApp} onCheckedChange={(v) => save.mutate({ category: c.category, inApp: v })} data-testid={`switch-pref-app-${c.category}`} />
                <span className={inAppOnly ? 'sr-only' : undefined} id={`pref-app-${c.category}`}>In the app</span>
              </label>
              {!inAppOnly && (
                <label className="flex items-center gap-2 text-small text-ink">
                  <Switch aria-labelledby={`pref-category-${c.category} pref-push-${c.category}`} checked={c.inApp && c.push} disabled={!c.inApp} onCheckedChange={(v) => save.mutate({ category: c.category, push: v })} data-testid={`switch-pref-push-${c.category}`} />
                  <span id={`pref-push-${c.category}`}>Phone</span>
                </label>
              )}
            </LayoutRow>
          </div>
        ))}
      </div>
    </section>
  );
}

const PUSH_TEXT: Record<PushStatus, string> = {
  unsupported: 'This browser cannot receive push notifications. Open ProTech OS in a browser with push support or read notifications here.',
  'not-configured': 'Ask an administrator to set up phone notifications. You can still read notifications here.',
  'needs-install': 'On iPhone: tap Share, then “Add to Home Screen”, open ProTech OS from there, and come back here.',
  blocked: 'Notifications are blocked for this site. Allow them in your browser or phone settings.',
  off: 'Get ProTech OS notifications on this device.',
  on: 'This device is registered for notifications.',
  reconnect: 'This device is no longer linked to this account. Reconnect to receive your alerts here.',
  error: 'Could not check this device. Check your connection and try again.',
};

interface PushTestResult {
  accepted: number;
  failed: number;
  expired: number;
  reason?: string;
}

function testSummary(result: PushTestResult) {
  const { accepted, expired, failed, reason } = result;
  return [
    accepted > 0 && `Push service accepted the test for ${accepted} ${accepted === 1 ? 'device' : 'devices'}. Check your phone for the alert.`,
    expired > 0 && `${expired} expired. Reconnect affected devices.`,
    failed > 0 && `${failed} failed. Retry or ask an admin to check Integration Health.`,
    reason,
  ].filter(Boolean).join(' ');
}

interface PackageDelivery {
  enrolledAt: string | null;
  inAppAt: string | null;
  pushAcceptedAt: string | null;
}

function deliverySummary(result: PackageDelivery) {
  if (!result.enrolledAt) return 'No phone registered for package alerts.';
  if (!result.inAppAt) return 'No delivery alerts since phone registration.';
  const when = (date: string) => new Date(date).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  const push = result.pushAcceptedAt ? `Push accepted ${when(result.pushAcceptedAt)}` : 'No push acceptance recorded';
  return `Latest delivery · In app ${when(result.inAppAt)} · ${push}`;
}

function PushCard() {
  const { user } = useAuth();
  const { toast } = useToast();
  const qc = useQueryClient();
  const [status, setStatus] = useState<PushStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const canTrack = (user?.access.protrack ?? 'none') !== 'none';
  const delivery = useQuery({
    queryKey: ['/api/notifications', 'package-delivery', user?.id],
    queryFn: () => get<PackageDelivery>('/api/notifications/package-delivery'),
    enabled: canTrack,
    staleTime: 0,
  });
  useEffect(() => {
    let active = true;
    pushStatus().catch(() => 'error' as const).then(next => { if (active) setStatus(next); });
    return () => { active = false; };
  }, []);
  async function run(fn: () => Promise<PushStatus>) {
    setBusy(true);
    setMessage('');
    try {
      setStatus(await fn());
      if (canTrack) void delivery.refetch();
    } catch {
      toast({ title: 'Could not update notifications', description: 'Check your connection and notification permissions, then try again.', variant: 'destructive' });
    } finally {
      setBusy(false);
    }
  }
  async function test(kind: 'general' | 'package') {
    setBusy(true);
    setMessage('Checking push delivery…');
    try {
      const result = await post<PushTestResult>('/api/notifications/test', { kind });
      setMessage(testSummary(result));
      if (result.expired) setStatus(await pushStatus().catch(() => 'error' as const));
      await qc.invalidateQueries({ queryKey: ['/api/notifications'] });
    } catch (err) {
      setMessage(err instanceof ApiError ? err.message : 'Could not confirm the test. Check your phone before retrying.');
    } finally {
      setBusy(false);
    }
  }
  return (
    <div data-glass-off="" className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl border border-line bg-surface px-4 py-2.5">
      <Smartphone className="size-4 shrink-0 text-ink-muted" />
      <p className="min-w-0 flex-1 basis-40 text-small text-ink" data-testid="text-push-status">{status ? PUSH_TEXT[status] : 'Checking this device…'}</p>
      <LayoutRow space="tight" wrap={false}>
        {status === 'error' && <Button size="sm" disabled={busy} onClick={() => run(pushStatus)}>Retry</Button>}
        {(status === 'off' || status === 'reconnect') && <Button size="sm" disabled={busy} onClick={() => run(enablePush)} data-testid="button-push-on"><BellRing /> {status === 'off' ? 'Turn on' : 'Reconnect'}</Button>}
        {status === 'on' && <Button size="sm" disabled={busy} variant="outline" onClick={() => run(disablePush)}>Turn off</Button>}
      </LayoutRow>
      {status && status !== 'not-configured' && status !== 'error' && (
        <div className="flex w-full flex-wrap items-center gap-1 border-t border-line pt-2">
          <p className="mr-auto text-xs text-ink-muted">Test your registered devices</p>
          <Button size="sm" disabled={busy} variant="ghost" tone="brand" onClick={() => test('general')} data-testid="button-push-test">Send me a test</Button>
          {canTrack && <Button size="sm" disabled={busy} variant="ghost" tone="brand" onClick={() => test('package')} data-testid="button-package-push-test">Test package alert</Button>}
          {canTrack && <p className="w-full text-xs text-ink-muted" data-testid="text-package-delivery">
            {delivery.isError ? 'Could not check recent deliveries.' : delivery.data ? deliverySummary(delivery.data) : 'Checking recent deliveries…'}
          </p>}
        </div>
      )}
      {message && <p role="status" className="w-full text-small text-ink">{message}</p>}
    </div>
  );
}

export function AccountPage() {
  const { user } = useAuth();
  const { toast } = useToast();
  const [form, setForm] = useState({ current: '', next: '', confirm: '' });
  const [error, setError] = useState<string | null>(null);
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (form.next !== form.confirm) return setError('The two new passwords do not match.');
    try {
      await post('/api/auth/password', { current: form.current, next: form.next });
      setForm({ current: '', next: '', confirm: '' });
      toast({ title: 'Password changed', description: 'Your other devices were signed out.' });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not change the password.');
    }
  }
  if (!user) return null;
  return (
    <div className="mx-auto max-w-xl space-y-4">
      <PageHeader title="Account" />
      <div className="rounded-xl border border-line bg-surface px-4 py-3 [overflow-wrap:anywhere]">
        <p className="font-semibold">{user.name}</p>
        <p className="text-sm text-ink-muted">{user.email}</p>
        <p className="text-sm text-ink-muted">{user.role}</p>
      </div>
      {user.authMethod === 'google' ? (
        <p className="text-sm text-ink-muted">You sign in with Google. Manage your password in your Google account.</p>
      ) : (
      <Card>
        <details>
          <summary className="cursor-pointer p-4 font-medium">Change ProTech OS password</summary>
          <CardContent>
          <form onSubmit={submit} className="space-y-4">
            {error && <Alert variant="destructive"><AlertDescription>{error}</AlertDescription></Alert>}
            {(['current', 'next', 'confirm'] as const).map((k) => (
              <div key={k} className="space-y-1.5">
                <Label htmlFor={`pw-${k}`}>{k === 'current' ? 'Current password' : k === 'next' ? 'New password' : 'Confirm password'}</Label>
                <Input id={`pw-${k}`} type="password" required value={form[k]} onChange={(e) => setForm({ ...form, [k]: e.target.value })} autoComplete={k === 'current' ? 'current-password' : 'new-password'} {...(k === 'next' && newPasswordProps)} />
                {k === 'next' && <p id="password-hint" className="text-sm text-ink-muted">{passwordHint}</p>}
              </div>
            ))}
            <Button type="submit">Change password</Button>
          </form>
          </CardContent>
        </details>
      </Card>
      )}
      {!user.authMethod && <p className="text-sm text-ink-muted">If you sign in only with Google, manage your password in Google.</p>}
    </div>
  );
}

export function NotFoundPage() {
  return (
    <div className="mx-auto max-w-md py-16 text-center">
      <h1 className="text-2xl font-semibold" data-testid="text-not-found">Page not found</h1>
      <p className="mt-2 text-sm text-muted-foreground">It may have moved, or you may not have access to it.</p>
      <div className="mt-6 flex justify-center gap-2">
        {document.referrer.startsWith(location.origin + '/') && window.history.length > 1 && <Button variant="outline" onClick={() => window.history.back()}>Back</Button>}
        <Button asChild><Link href="/">Go home</Link></Button>
      </div>
    </div>
  );
}
