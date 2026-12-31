import { useMutation, useQuery, useQueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Bell, ChevronRight, Landmark, Receipt, CreditCard, Cable, MessageSquare } from 'lucide-react';
import { Link } from 'wouter';
import { getModule } from '@shared/modules';
import type { NotificationAppView, NotificationPreferencesView } from '@shared/notifications';
import { PageHeader } from '@/components/page-chrome';
import { LoadError } from '@/components/load-error';
import { LayoutRow, LayoutStack } from '@/components/ui/layout-stack';
import { Switch } from '@/components/ui/switch';
import { useToast } from '@/hooks/use-toast';
import { useAuth } from '@/hooks/use-auth';
import { get, put } from '@/lib/api';
import { isIPhoneApp } from '@/lib/iphone-app';
import { ModuleIcon } from '@/shell/ModuleIcon';
import { Group, GroupNote } from './grouped';
import { PushCard } from './main';
import { queryClient as packageClient } from './protrack-app/lib/queryClient';
import { NotificationSettings as PackageTeamAlerts } from './protrack-app/components/notification-settings';
import { queryClient as clockClient } from './timeclock-app/lib/queryClient';
import { TimeclockTeamAlerts } from './timeclock-team-alerts';

const endpoint = '/api/notifications/preferences';
type Choice = { module: string; enabled: boolean } | { category: string; inApp?: boolean; push?: boolean };
function AppSymbol({ id }: { id: string }) {
  const icon = getModule(id)?.icon;
  const extra: Record<string, typeof Bell> = { accounting: Landmark, payments: CreditCard, invoices: Receipt, conduit: Cable, feedback: MessageSquare };
  const Icon = extra[id] ?? Bell;
  return <span aria-hidden className="shrink-0 text-ink-muted">
    {icon ? <ModuleIcon name={icon} className="size-4" /> : <Icon className="size-4" />}
  </span>;
}

export function NotificationSettingsPage({ module }: { module?: string }) {
  const { user } = useAuth();
  const { toast } = useToast();
  const client = useQueryClient();
  const native = isIPhoneApp();
  const key = [endpoint, user?.id];
  const { data, error, refetch } = useQuery({
    queryKey: key, queryFn: () => get<NotificationPreferencesView>(endpoint), staleTime: 0,
  });
  const save = useMutation({
    mutationFn: (body: Choice) => put<NotificationPreferencesView>(endpoint, body),
    onSuccess: result => { client.setQueryData(key, result); },
    onError: (e: Error) => toast({ title: 'Could not save notifications', description: e.message, variant: 'destructive' }),
  });
  const selected = data?.apps.find(a => a.module === module);
  const title = <PageHeader title={selected?.name ?? 'Notifications'} />;
  if (error) return <>{title}<LoadError label="notification preferences" error={error} retry={() => void refetch()} /></>;
  if (!data) return <>{title}<p role="status">Loading notifications…</p></>;
  const master = (app: NotificationAppView) => <Switch data-testid={'mute-' + app.module}
    aria-label={'Allow ' + app.name + ' notifications'} checked={app.enabled} disabled={save.isPending}
    onCheckedChange={enabled => save.mutate({ module: app.module, enabled })} />;
  const localOnly = <p className="text-small text-ink-muted">This iPhone app supports in-app alerts only. Lock Screen delivery is unavailable.</p>;
  if (!module) return <>
    {title}
    {native ? localOnly : <PushCard />}
    <Group title="My apps">
      {data.apps.map(app => <LayoutRow key={app.module} wrap={false} space="group" className="px-4" data-testid={'row-notification-app-' + app.module}>
        {!app.events.length ? <>
          <AppSymbol id={app.module} />
          <span className="min-w-0 flex-1 py-3 text-sm">{app.name}</span>
          <span className="text-small text-ink-muted">No notifications</span>
        </> : <>
          <Link href={'/settings/notifications/' + app.module} data-testid={'open-notification-app-' + app.module}
            className="flex min-w-0 flex-1 items-center gap-3 py-3 text-sm hover:text-brand-ink">
            <AppSymbol id={app.module} />
            <span className="min-w-0 flex-1 font-medium">{app.name}</span>
            <span className="shrink-0 text-small tabular-nums text-ink-muted">
              {app.enabled ? app.events.filter(e => e.inApp).length + ' of ' + app.events.length : 'Off'}
            </span>
            <ChevronRight className="size-4 shrink-0 text-ink-muted" />
          </Link>
          {master(app)}
        </>}
      </LayoutRow>)}
    </Group>
  </>;
  if (!selected?.events.length) return <>{title}<Group><GroupNote>No notification options available.</GroupNote></Group></>;
  const phone = !native && selected.events.some(e => e.pushSupported);
  const manage = user?.access[module] === 'manage';
  return <>
    {title}
    <LayoutStack space="related" data-testid="card-notification-preferences">
      <Group>
        <LayoutRow className="justify-between px-4 py-3" wrap={false}>
          <span className="text-sm font-medium">Allow notifications</span>
          {master(selected)}
        </LayoutRow>
        {!selected.enabled && <GroupNote>Muted for you. Your choices are saved.</GroupNote>}
      </Group>
      {native && localOnly}
      <div className="flex items-center gap-3 px-4 pt-2 text-small font-medium text-ink-muted">
        <span className="flex-1">My alerts</span><span className="w-12 text-center">In-app</span>
        {phone && <span className="w-12 text-center">Phone</span>}
      </div>
      <Group>
        {selected.events.map(e => (
          <LayoutRow space="group" wrap={false} key={e.category} className="px-4 py-2.5" data-testid={'row-pref-' + e.category}>
            <div className="min-w-0 flex-1">
              <p className="text-sm font-medium">{e.label}</p>
              <p className="text-small text-ink-muted">{e.description}</p>
            </div>
            <span className="flex w-12 shrink-0 justify-center">
              <Switch data-testid={'switch-pref-app-' + e.category} aria-label={e.label + ' In the app'}
                checked={e.inApp} disabled={!selected.enabled || save.isPending}
                onCheckedChange={inApp => save.mutate({ category: e.category, inApp })} />
            </span>
            {phone && <span className="flex w-12 shrink-0 justify-center">
              {e.pushSupported && <Switch data-testid={'switch-pref-push-' + e.category} aria-label={e.label + ' Phone'}
                checked={e.inApp && e.push} disabled={!selected.enabled || !e.inApp || save.isPending}
                onCheckedChange={push => save.mutate({ category: e.category, push })} />}
            </span>}
          </LayoutRow>
        ))}
      </Group>
      <p className="text-small text-ink-muted">These choices affect only you. Team rules still apply.{phone && ' Phone alerts also require a registered device.'}</p>
    </LayoutStack>
    {module === 'protrack' && !native && <PushCard packageOnly />}
    {manage && module === 'protrack' && <QueryClientProvider client={packageClient}><PackageTeamAlerts /></QueryClientProvider>}
    {manage && module === 'timeclock' && <QueryClientProvider client={clockClient}><TimeclockTeamAlerts /></QueryClientProvider>}
  </>;
}
