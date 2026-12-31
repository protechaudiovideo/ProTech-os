import { NotificationSettingsPage } from './notification-settings';
import { LayoutStack } from '@/components/ui/layout-stack';
import { SearchField } from '@/components/ui/search-field';
import { Button } from '@/components/ui/button';
import { Segmented } from '@/components/ds/segmented';
import { PageTools } from '@/shell/PageTools';
import { ModuleTabs, PageHeader } from '@/components/page-chrome';
import { useRef, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { patch } from '@/lib/api';
import { isIPhoneApp } from '@/lib/iphone-app';
import { Switch } from '@/components/ui/switch';
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog';
import { Link, useRoute } from 'wouter';
import {
  History, Bell, Boxes, Building2, ChevronRight, CircleDollarSign, HardDrive,
  MessagesSquare, MonitorSmartphone, PencilRuler, SlidersHorizontal, Users, X,
} from 'lucide-react';
import { useAuth } from '@/hooks/use-auth';
import { useTheme } from '@/hooks/use-theme';
import type { AuthState, Me } from '@/lib/types';
import { cn } from '@/lib/utils';

// The directory is local. Never mount an editor, start a scan or request a provider status to populate it.
type Row = [title: string, detail: string, href: string, visible: boolean, keywords?: string];
type Group = { key: string; name: string; icon: typeof Bell; rows: Row[] };
export function settingsGroups(user: Me): Group[] {
  const admin = user.isAdmin;
  const has = (app: string) => (user.access[app] ?? 'none') !== 'none';
  const manages = (app: string) => user.access[app] === 'manage';
  const jobs = has('crm') && (admin || manages('projects'));
  const finance = admin || has('balances');
  const groups: Group[] = [
    { key: 'personal', name: 'My preferences', icon: SlidersHorizontal, rows: [
      ['Appearance', 'Light, dark or match this device', '/settings/personal', true, 'theme display'],
      ['Face ID', 'Lock the iPhone app when you leave', '/settings/personal#iphone-lock', user.kind !== 'device', 'faceid touch id unlock security passcode five minutes'],
      ['My account', 'Sign-in and password guidance', '/account', true, 'Google login'],
    ] },
    { key: 'notifications', name: 'Notifications', icon: Bell, rows: [
      ['Notifications', 'Choose alerts by app and test this device', '/settings/notifications', user.kind !== 'device', 'push phone alerts'],
    ] },
    { key: 'activity', name: 'All activity', icon: History, rows: [
      ['All activity', 'Search recent changes across apps', '/activity/all', admin && user.kind !== 'device', 'history logs'],
    ] },
    { key: 'access', name: 'People and access', icon: Users, rows: [
      ['Users', 'Invite team members and assign roles', '/admin/users', admin],
      ['Roles', 'Access to apps, files and company tools', '/admin/roles', admin, 'permissions'],
      ['Bot tokens', 'Choose what bots can access and review their activity', '/admin/tokens', admin, 'MCP GrokBot Projects'],
      ['Feedback', 'Review team suggestions and bug reports', '/admin/feedback', admin, 'feature requests issues'],
    ] },
    { key: 'company', name: 'Company defaults', icon: Building2, rows: [
      ['Business rules', 'Shared policies, routing and timing', '/admin/business-rules', admin, 'vendors purchase orders ship to'],
      ['Automations', admin ? 'Company workflows and schedules' : 'View company workflows and schedules', '/admin/automations', admin || manages('projects')],
      ['Proposal branding', 'Business details, logo and workspace export', '/proposals/settings', has('proposals'), 'Proposals logo company identity'],
      ['Timeclock', 'Clock preferences and team rules by role', '/timeclock/settings', has('timeclock'), 'time clock leave calendar digest'],
      ['Parking Tickets', 'Vehicles and approval policy', '/parking-tickets/settings', manages('parkingtickets')],
    ] },
    { key: 'jobs', name: 'Jobs and materials', icon: Boxes, rows: [
      ['Job settings', 'Shared by Clients and Projects · van checklist and messages', '/job-settings', jobs, 'CRM sundries'],
      ['Project defaults', 'Calendar lookup, scope and technician checklists', '/jobs/settings?section=jobs', has('projects'), 'Projects AI'],
      ['Materials and tracking', 'Projects · Inventory deductions and Package Track sync', '/jobs/settings?section=materials', has('projects'), 'stock package tracking reservations'],
      ['Documents and manuals', 'Projects · uploads, matching and reports', '/jobs/settings?section=documents', has('projects'), 'PDF export'],
      ['Project lists', 'Projects · vendors, statuses and pickup locations', '/jobs/settings?section=lists', has('projects'), 'dropdowns systems category item types'],
      ['Inventory', manages('inventory') ? 'Stock rules and CSV export' : 'Stock rules and access', '/inventory/settings', has('inventory'), 'CSV reserved'],
      ['Package Track', 'Package labels, photo requirements and email scans', '/protrack/settings', has('protrack'), 'Protrack Gmail mailbox package tracking alerts'],
      ['Purchasing', 'Order limits, price tolerance and returns', '/purchasing/settings', admin && has('purchasing'), 'approval'],
    ] },
    { key: 'communications', name: 'Communications', icon: MessagesSquare, rows: [
      ['Job messages', 'Client texts for job confirmations and follow-ups', '/job-settings?section=messages', jobs && admin, 'wifi SMS reviews reminders'],
      ['Auto SMS', 'Appointment texts, approvals and opt-outs', '/auto-sms/settings', has('autosms'), 'appointments ClickSend'],
      ['Sign', 'Signature emails, reminders, expiry and branding', '/sign/settings', has('sign'), 'signature email'],
      ['Client portal', 'Client channels and sign-off reminders', '/admin/integrations?section=client-portal', admin, 'proposals SMS'],
    ] },
    { key: 'finance', name: 'Finance', icon: CircleDollarSign, rows: [
      ['Vendor Credentials', 'Manage and test Account Balances logins', '/admin/vendor-credentials', admin, 'username password sign in Snap AV SnapAV Snap One SnapOne Partner Store Origin Acoustics'],
      ['Accounting', 'QuickBooks connection and mappings', '/accounting', finance, 'invoices QBO'],
      ['Invoices', 'Invoice defaults and overdue reminders', '/invoices', finance],
      ['Proposal library', 'Rates, payment terms, schedules and service plans', '/proposals/library', has('proposals'), 'Proposals labor milestones payments deposits'],
    ] },
    { key: 'integrations', name: 'Integrations', icon: MonitorSmartphone, rows: [
      ['Integration Health', 'Connections, scheduled jobs and delivery controls', '/admin/health', admin, 'status sync queue access errors'],
      ['Connected services', 'Phone, meetings, Slack and shared accounts', '/admin/integrations', admin, 'JustCall Fireflies Plaud'],
      ['Google Calendar', 'Shared work calendars for Projects, Time Clock and Auto SMS', '/admin/integrations?section=google_calendar', admin, 'Projects Auto SMS Timeclock'],
      ['AI availability', 'Shared provider status for supported apps', '/admin/integrations?section=ai', admin, 'Claude Anthropic Projects Parking consultations'],
    ] },
    { key: 'design', name: 'Design defaults', icon: PencilRuler, rows: [
      ['Rack design', 'Rack Builder · device library, spacing and weight rules', '/rack-builder/devices', manages('rackbuilder'), 'vent gap heavy gear rackbuilder equipment'],
    ] },
    { key: 'maintenance', name: 'Maintenance', icon: HardDrive, rows: [
      ['Design System', 'Preview the components used across ProTech OS', '/design', admin, 'UI'],
      ['Projects audit history', 'Review changes to project records', '/jobs/admin/audit', manages('projects'), 'log'],
      ['Data move', 'Review legacy transfers and verification', '/admin/data-move', admin, 'migration imports'],
    ] },
  ];
  return groups.map(g => ({ ...g, rows: g.rows.filter(r => r[3]) })).filter(g => g.rows.length);
}

// Group only visible destinations. Keep search results ranked by title instead.
function sections(group: Group, filtering: boolean): [string, Row[]][] {
  if (filtering) return [['', group.rows]];
  const groups = new Map<string, Row[]>();
  for (const row of group.rows) {
    const href = row[2];
    let heading = '';
    switch (group.key) {
      case 'company':
        heading = href.startsWith('/admin/') ? 'Shared rules' : 'App defaults';
        break;
      case 'jobs':
        heading = href === '/job-settings' ? 'Shared jobs' : href.startsWith('/jobs/') ? 'Projects' : 'Stock and ordering';
        break;
      case 'maintenance':
        heading = href === '/design' || href === '/jobs/admin/audit' ? 'Diagnostics' : 'Legacy transfers';
    }
    const rows = groups.get(heading) ?? [];
    rows.push(row);
    groups.set(heading, rows);
  }
  return Array.from(groups);
}

type LockChoice = NonNullable<Me['iphoneLock']>;
function IPhoneLock({ user }: { user: Me }) {
  const client = useQueryClient();
  const [confirm, setConfirm] = useState(false);
  const mode = user.iphoneLock ?? 'immediate';
  const enabled = mode !== 'off';
  // The old shell always locks immediately, even after saving this preference.
  // This hint only controls explanatory text. iOS enforces the lock.
  const needsUpdate = isIPhoneApp() && !/\bProTechLock\/\d+/.test(navigator.userAgent);
  const save = useMutation({
    mutationFn: (iphoneLock: LockChoice) => patch<{ iphoneLock: LockChoice }>('/api/auth/iphone-lock', { iphoneLock }),
    retry: false,
    onSuccess: async ({ iphoneLock }) => {
      const queryKey = ['/api/auth/state'];
      await client.cancelQueries({ queryKey });
      client.setQueryData<AuthState>(queryKey, old => old?.user?.id === user.id
        ? { ...old, user: { ...old.user, iphoneLock } } : old);
    },
  });
  return <LayoutStack space="related" id="iphone-lock" className="px-3.5 py-3" aria-busy={save.isPending}>
    <label className="flex cursor-pointer items-center justify-between gap-3" htmlFor="iphone-lock-switch">
      <span className="text-sm font-medium">Face ID <span className="text-xs font-normal text-ink-muted">· iPhone app</span>
        <span className="mt-0.5 block text-xs font-normal leading-4 text-ink-muted">
          {enabled ? 'Lock ProTech OS when you leave the app.' : 'Skip the unlock prompt when you return.'}
        </span>
      </span>
      <Switch id="iphone-lock-switch" data-testid="iphone-lock" aria-label="Face ID" className="shrink-0"
        disabled={save.isPending} checked={enabled}
        onCheckedChange={on => on ? save.mutate('fiveMinutes') : setConfirm(true)} />
    </label>
    {enabled && <Segmented<'immediate' | 'fiveMinutes'> aria-label="Lock after leaving" size="compact"
      value={mode} onChange={next => { if (!save.isPending && next !== mode) save.mutate(next); }}
      options={[{ value: 'immediate', label: 'Immediately' }, { value: 'fiveMinutes', label: 'After 5 min' }]} />}
    <p className="text-xs text-ink-muted">{needsUpdate
      ? 'This iPhone still locks immediately. Your preference applies once you install ProTech OS build 12 or later.'
      : 'Applies to your iPhones with ProTech OS build 12 or later. Your phone can also use Touch ID or its passcode.'}</p>
    {save.isError && <p role="alert" className="text-small text-destructive">Couldn’t save your app lock setting. Try again.</p>}
    <AlertDialog open={confirm} onOpenChange={setConfirm}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Turn off app lock?</AlertDialogTitle>
          <AlertDialogDescription>Anyone using one of your unlocked iPhones could open your signed-in workspace. This applies to all your iPhones.</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction onClick={() => save.mutate('off')}>Turn off</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  </LayoutStack>;
}

function Appearance() {
  const { choice, setChoice } = useTheme();
  return <LayoutStack space="related" className="px-3.5 py-3">
    <p className="text-sm font-medium">Appearance <span className="text-xs font-normal text-ink-muted">· This device</span></p>
    <Segmented aria-label="Appearance" size="compact" className="w-full" value={choice} onChange={setChoice}
      options={[
        { value: 'light', label: 'Light' },
        { value: 'dark', label: 'Dark' },
        { value: 'system', label: 'System', ariaLabel: 'System (match device)' },
      ]} />
  </LayoutStack>;
}

const rowStyle = 'flex min-h-12 items-center gap-3 px-3.5 py-2.5 transition-colors hover:bg-accent focus-visible:bg-accent aria-[current=page]:bg-brand-soft';
const panel = 'divide-y divide-line overflow-hidden rounded-2xl border border-line bg-surface shadow-sm';

export function SettingsHub() {
  const { user } = useAuth();
  const [, params] = useRoute('/settings/:group');
  const [, notification] = useRoute('/settings/notifications/:app');
  const [search, setSearch] = useState('');
  const searchField = useRef<HTMLInputElement>(null);
  if (!user) return null;
  const groups = settingsGroups(user);
  const current = groups.find(g => g.key === (notification ? 'notifications' : params?.group));
  const destination = (key: string) => key === 'activity' ? '/activity/all' : '/settings/' + key;
  if (current?.key === 'notifications') return <LayoutStack space="section" className="mx-auto max-w-3xl" data-testid="settings-hub">
    <ModuleTabs label="Settings categories" tabs={groups.map(({ key, name, icon }) => ({
      href: destination(key), label: name, icon, testId: 'settings-' + key,
    }))} />
    <NotificationSettingsPage key={notification?.app ?? 'index'} module={notification?.app} />
  </LayoutStack>;
  const terms = search.toLowerCase().trim().split(/\s+/);
  const filtering = !!search.trim();
  const rank = ([name]: Row) => terms.every(t => name.toLowerCase().includes(t)) ? 0 : 1;
  const results = filtering ? groups.map(g => ({ ...g, rows: g.rows.filter(([name, detail, href, , keys]) => {
    // Keep the former sidebar destinations findable by their old group name.
    const admin = href.startsWith('/admin/') || href === '/job-settings' || href === '/design';
    const text = [g.name, name, detail, keys, admin ? 'admin' : ''].join(' ').toLowerCase();
    return terms.every(t => text.includes(t));
  }).sort((a, b) => rank(a) - rank(b)) }))
    .filter(g => g.rows.length)
    .sort((a, b) => rank(a.rows[0]!) - rank(b.rows[0]!)) : [current ?? groups[0]!];
  return <LayoutStack space="section" className="mx-auto max-w-4xl" data-testid="settings-hub">
    <PageHeader title={current?.name ?? 'Settings'} />
    {current && !filtering && <ModuleTabs label="Settings categories"
      tabs={groups.map(({ key, name, icon }) => ({ href: destination(key), label: name, icon, testId: 'settings-' + key }))} />}
    <PageTools searchWidth="wide" search={
      <SearchField inToolbar ref={searchField} className="flex-1" variant="embedded" label="Search settings" data-testid="search-settings"
        value={search} onChange={e => setSearch(e.target.value)}
        suffix={search && <Button type="button" variant="ghost" size="icon" tabIndex={0} aria-label="Clear search"
          className="absolute right-0 focus-visible:-outline-offset-3!"
          onClick={() => { setSearch(''); searchField.current?.focus({ preventScroll: true }); }}>
          <X aria-hidden />
        </Button>}
      />
    } />
    <div className={cn('grid items-start gap-5', !current && !filtering && 'md:grid-cols-[17.5rem_minmax(0,1fr)]')}>
      {!current && !filtering && <nav aria-label="Settings categories" className={panel}>
        {groups.map(({ key, icon: Icon, name }) => <Link key={key} href={destination(key)} data-testid={'settings-' + key}
          aria-current={groups[0]?.key === key ? 'page' : undefined}
          className={cn(rowStyle, 'max-md:aria-[current=page]:bg-transparent')}>
          <span className="grid size-8 shrink-0 place-items-center rounded-[10px] bg-brand-soft text-brand-ink"><Icon className="size-[18px]" /></span>
          <span className="min-w-0 flex-1 text-sm font-medium">{name}</span>
          <ChevronRight className="size-4 shrink-0 text-ink-muted"/>
        </Link>)}
      </nav>}
      <div className={cn('min-w-0 space-y-4', !current && !filtering && 'hidden md:block')}>
        {results.map(g => <section key={g.key}>
          <h2 className={cn('mb-2 px-1 text-sm font-semibold text-ink-muted', !filtering && (current ? 'sr-only' : 'hidden md:block'))}>{g.name}</h2>
          {sections(g, filtering).map(([heading, rows]) => <div key={heading}>
            {heading && <h3 className="mb-1.5 mt-3 px-1 text-xs font-medium text-ink-muted">{heading}</h3>}
            <div className={panel}>
              {rows.map(([title, detail, href]) => href === '/settings/personal' && !filtering ? <Appearance key={href}/> :
                href === '/settings/personal#iphone-lock' ? <IPhoneLock key={user.id} user={user} /> :
                <Link className={rowStyle} href={href} key={href} onClick={() => setSearch('')}>
                  <span className="min-w-0 flex-1 text-sm font-medium">{title}
                    <span className="mt-0.5 block text-xs font-normal leading-4 text-ink-muted">{detail}</span>
                  </span>
                  <ChevronRight className="size-4 shrink-0 text-ink-muted"/>
                </Link>)}
            </div>
          </div>)}
        </section>)}
        {!results.length && <p role="status" className="py-6 text-center text-sm text-ink-muted">No matching settings. Try an app name or a shorter search.</p>}
      </div>
    </div>
  </LayoutStack>;
}
