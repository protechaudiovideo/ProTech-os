import { useEffect, useState } from 'react';
import { Link } from 'wouter';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { BellRing, Smartphone } from 'lucide-react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { useToast } from '@/hooks/use-toast';
import { useAuth } from '@/hooks/use-auth';
import { ApiError, post } from '@/lib/api';
import { disablePush, enablePush, pushStatus, type PushStatus } from '@/lib/push';
import type { ModuleWithLevel } from '@/lib/types';
import type { Notification } from '@shared/schema';
import { getModule } from '@shared/modules';
import { ModuleIcon } from '@/shell/ModuleIcon';
import { MODULE_HOME } from '@/lib/module-home';

const LEVEL_LABEL = { view: 'View', edit: 'Edit', manage: 'Manage', none: '' } as const;

export function PageHeader({ title, description, actions }: { title: string; description?: string; actions?: React.ReactNode }) {
  return (
    <div className="mb-6 flex flex-wrap items-end justify-between gap-3">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight" data-testid="text-page-title">{title}</h1>
        {description && <p className="mt-1 text-sm text-muted-foreground">{description}</p>}
      </div>
      {actions}
    </div>
  );
}

export function HomePage() {
  const { user } = useAuth();
  const { data: modules = [], isLoading } = useQuery<ModuleWithLevel[]>({ queryKey: ['/api/modules'] });
  return (
    <div className="mx-auto max-w-6xl">
      <PageHeader title={`Hello, ${user?.name.split(' ')[0] ?? ''}`} description="Your ProTech OS modules." />
      {isLoading ? null : modules.length === 0 ? (
        <Card><CardContent className="py-8 text-center text-sm text-muted-foreground">You don’t have access to any modules yet. Ask an admin.</CardContent></Card>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3" data-testid="grid-modules">
          {modules.map((m) => (
            <Link key={m.key} href={MODULE_HOME[m.key]?.href ?? `/m/${m.key}`} data-testid={`card-module-${m.key}`}>
              <Card className="hover-elevate h-full">
                <CardHeader className="flex flex-row items-start gap-3 space-y-0">
                  <span className="flex size-10 shrink-0 items-center justify-center rounded-md bg-accent text-accent-foreground"><ModuleIcon name={m.icon} className="size-5" /></span>
                  <div className="min-w-0">
                    <CardTitle className="text-base">{m.name}</CardTitle>
                    <CardDescription className="mt-1">{m.description}</CardDescription>
                  </div>
                  <Badge variant="secondary" className="ml-auto shrink-0">{LEVEL_LABEL[m.level]}</Badge>
                </CardHeader>
              </Card>
            </Link>
          ))}
        </div>
      )}
    </div>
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
  const qc = useQueryClient();
  const { data } = useQuery<{ items: Notification[]; unread: number }>({ queryKey: ['/api/notifications'] });
  const refresh = () => qc.invalidateQueries({ queryKey: ['/api/notifications'] });
  const readAll = useMutation({ mutationFn: () => post('/api/notifications/read-all'), onSuccess: refresh });
  const items = data?.items ?? [];
  return (
    <div className="mx-auto max-w-3xl">
      <PageHeader
        title="Notifications"
        actions={data?.unread ? <Button variant="outline" onClick={() => readAll.mutate()} data-testid="button-read-all">Mark all read</Button> : null}
      />
      <PushCard />
      <Card className="mt-4">
        <CardContent className="divide-y p-0">
          {items.length === 0 && <p className="p-6 text-center text-sm text-muted-foreground">Nothing yet.</p>}
          {items.map((n) => (
            <div key={n.id} className="flex gap-3 p-4" data-testid={`row-notification-${n.id}`}>
              <span className={`mt-1.5 size-2 shrink-0 rounded-full ${n.readAt ? 'bg-transparent' : 'bg-primary'}`} />
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-baseline gap-x-2">
                  <span className="font-medium">{n.title}</span>
                  <span className="text-xs text-muted-foreground">{getModule(n.module)?.name ?? 'ProTech OS'} · {new Date(n.createdAt).toLocaleString()}</span>
                </div>
                {n.body && <p className="text-sm text-muted-foreground">{n.body}</p>}
              </div>
              {n.url && (
                <Button variant="ghost" size="sm" asChild onClick={() => !n.readAt && post(`/api/notifications/${n.id}/read`).then(refresh)}>
                  <Link href={n.url}>Open</Link>
                </Button>
              )}
            </div>
          ))}
        </CardContent>
      </Card>
    </div>
  );
}

const PUSH_TEXT: Record<PushStatus, string> = {
  unsupported: 'This browser cannot receive push notifications.',
  'not-configured': 'Phone notifications are not switched on for ProTech OS yet.',
  'needs-install': 'On iPhone: tap Share, then “Add to Home Screen”, open ProTech OS from there, and come back here.',
  blocked: 'Notifications are blocked for this site. Allow them in your browser or phone settings.',
  off: 'Get ProTech OS notifications on this device.',
  on: 'This device gets ProTech OS notifications.',
};

function PushCard() {
  const { toast } = useToast();
  const qc = useQueryClient();
  const [status, setStatus] = useState<PushStatus | null>(null);
  useEffect(() => {
    pushStatus().then(setStatus).catch(() => setStatus('unsupported'));
  }, []);
  async function run(fn: () => Promise<PushStatus>) {
    try {
      setStatus(await fn());
    } catch (err) {
      toast({ title: 'Could not change notifications', description: (err as Error).message, variant: 'destructive' });
    }
  }
  async function test() {
    await post('/api/notifications/test');
    await qc.invalidateQueries({ queryKey: ['/api/notifications'] });
    toast({ title: 'Test sent' });
  }
  return (
    <Card>
      <CardContent className="flex flex-wrap items-center gap-3 py-4">
        <Smartphone className="size-5 text-muted-foreground" />
        <p className="flex-1 text-sm" data-testid="text-push-status">{status ? PUSH_TEXT[status] : 'Checking this device…'}</p>
        {status === 'off' && <Button size="sm" onClick={() => run(enablePush)} data-testid="button-push-on"><BellRing /> Turn on</Button>}
        {status === 'on' && <Button size="sm" variant="outline" onClick={() => run(disablePush)}>Turn off</Button>}
        <Button size="sm" variant="ghost" onClick={test} data-testid="button-push-test">Send me a test</Button>
      </CardContent>
    </Card>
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
      <PageHeader title="Account" description={`${user.name} · ${user.email} · ${user.role}`} />
      <Card>
        <CardHeader><CardTitle className="text-base">Change password</CardTitle></CardHeader>
        <CardContent>
          <form onSubmit={submit} className="space-y-4">
            {error && <Alert variant="destructive"><AlertDescription>{error}</AlertDescription></Alert>}
            {(['current', 'next', 'confirm'] as const).map((k) => (
              <div key={k} className="space-y-1.5">
                <Label htmlFor={`pw-${k}`}>{k === 'current' ? 'Current password' : k === 'next' ? 'New password (10 characters or more)' : 'New password again'}</Label>
                <Input id={`pw-${k}`} type="password" required value={form[k]} onChange={(e) => setForm({ ...form, [k]: e.target.value })} autoComplete={k === 'current' ? 'current-password' : 'new-password'} />
              </div>
            ))}
            <Button type="submit">Change password</Button>
          </form>
        </CardContent>
      </Card>
    </div>
  );
}

export function NotFoundPage() {
  return (
    <div className="mx-auto max-w-md py-16 text-center">
      <h1 className="text-2xl font-semibold" data-testid="text-not-found">Page not found</h1>
      <p className="mt-2 text-sm text-muted-foreground">It may have moved, or you may not have access to it.</p>
      <Button asChild className="mt-6"><Link href="/">Go home</Link></Button>
    </div>
  );
}
