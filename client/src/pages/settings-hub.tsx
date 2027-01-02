import { createContext, useContext, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link, useRoute, useSearch } from 'wouter';
import { useHistoryState } from 'wouter/use-browser-location';
import { useIsPhone } from '@/components/ds/use-phone';
import { IPhoneLock, PersonalPreferences } from './personal-preferences';
import { Group } from './grouped';
import { loadApp } from '@/shell/AppOpening';
import { NotificationSettingsPage } from './notification-settings';
import { LayoutStack } from '@/components/ui/layout-stack';
import { SearchField } from '@/components/ui/search-field';
import { Button } from '@/components/ui/button';
import { PageTools } from '@/shell/PageTools';
import { ModuleTabs, PageHeader } from '@/components/page-chrome';
import {
  History, Bell, Boxes, Building2, ChevronRight, CircleDollarSign, HardDrive,
  MessagesSquare, MonitorSmartphone, PencilRuler, SlidersHorizontal, Users, X,
} from 'lucide-react';
import type { Me } from '@/lib/types';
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
      ['Start page', 'Choose which app opens first', '/settings/personal#start-page', true, 'home default launch today startup'],
      ['Reduce transparency', 'Solid navigation and search backgrounds', '/settings/personal#reduce-transparency', true, 'glass display accessibility'],
      ['Appearance', 'Light, dark or match this device', '/settings/personal#appearance', true, 'theme display'],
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
    { key: 'company', name: 'Company and time', icon: Building2, rows: [
      ['Business rules', 'Shared policies, routing and timing', '/admin/business-rules', admin, 'vendors purchase orders ship to'],
      ['Automations', admin ? 'Company workflows and schedules' : 'View company workflows and schedules', '/admin/automations', admin || manages('projects')],
      ['Proposal branding', 'Business details, logo and workspace export', '/proposals/settings', has('proposals'), 'Proposals logo company identity'],
      ['Timeclock', 'Clock preferences and team rules by role', '/timeclock/settings', has('timeclock'), 'time clock leave calendar digest'],
      ['Payroll', 'Pay settings by worker', '/timeclock/settings?section=payroll', manages('timeclock'), 'wages pay rate'],
      ['Time off', 'Leave and paid time off', '/timeclock/settings?section=leave', manages('timeclock'), 'PTO vacation'],
      ['Parking Tickets', 'Vehicles and approval policy', '/parking-tickets/settings', manages('parkingtickets')],
    ] },
    { key: 'jobs', name: 'Jobs and materials', icon: Boxes, rows: [
      ['Job settings', 'Shared by Clients and Projects · van checklist and messages', '/job-settings', jobs, 'CRM sundries'],
      ['Project defaults', 'Calendar lookup, scope and technician checklists', '/jobs/settings?section=jobs', has('projects'), 'Projects AI'],
      ['Materials and tracking', 'Projects · Inventory deductions and Package Track sync', '/jobs/settings?section=materials', has('projects'), 'stock package tracking reservations'],
      ['Documents and manuals', 'Projects · uploads, matching and reports', '/jobs/settings?section=documents', has('projects'), 'PDF export'],
      ['Project lists', 'Projects · vendors, statuses and pickup locations', '/jobs/settings?section=lists', has('projects'), 'dropdowns systems category item types'],
      ['Inventory', manages('inventory') ? 'Stock rules and CSV export' : 'Stock rules and access', '/inventory/settings', has('inventory'), 'CSV reserved'],
      ['Package Track', manages('protrack') ? 'Labels, package photos and Gmail scans' : 'Package labels', '/protrack/settings', has('protrack'), 'Protrack package tracking alerts'],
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
      ['QuickBooks', 'Connect accounting, map items and review sync', '/accounting', finance, 'invoices QBO'],
      ['Invoice reminders', 'Overdue email, sender and message', '/settings/finance?section=reminders', finance, 'invoices late payments'],
      ['Payments and receipts', 'Stripe, card fees and invoice delivery', '/settings/finance?section=payments', finance, 'auto send email bank ACH'],
      ['Proposal library', 'Rates, payment terms, schedules and service plans', '/proposals/library', has('proposals'), 'Proposals labor milestones payments deposits'],
    ] },
    { key: 'integrations', name: 'Connections', icon: MonitorSmartphone, rows: [
      ['Integration Health', 'Connections, scheduled jobs and delivery controls', '/admin/health', admin, 'status sync queue access errors'],
      ['Connected services', 'Phone, meetings, Slack and shared accounts', '/admin/integrations', admin, 'JustCall Fireflies Plaud'],
      ['Google Calendar', 'Shared work calendars for Projects, Time Clock and Auto SMS', '/admin/integrations?section=google_calendar', admin, 'Projects Auto SMS Timeclock'],
      ['Gmail for Package Track', 'Mailbox access and package email scans', '/protrack/settings', manages('protrack'), 'inbox tracking login'],
      ['Shared AI services', 'OpenAI drafts and Deepgram transcription', '/admin/integrations?section=ai', admin, 'AI availability Projects Parking consultations'],
      ['OpenRouter', 'Product research, testing and limits', '/admin/integrations?section=openrouter', admin, 'AI'],
      ['Plaud', 'Recordings and transcripts', '/admin/integrations?section=plaud', admin],
      ['Fireflies', 'Meeting notes and transcripts', '/admin/integrations?section=fireflies', admin],
      ['JustCall', 'Phone calls and messages', '/admin/integrations?section=justcall', admin],
      ['Slack', 'Team messages and alerts', '/admin/integrations?section=slack', admin],
    ] },
    { key: 'design', name: 'Rack design', icon: PencilRuler, rows: [
      ['Rack design', 'Rack Builder · device library, spacing and weight rules', '/rack-builder/devices', manages('rackbuilder'), 'vent gap heavy gear rackbuilder equipment'],
    ] },
    { key: 'maintenance', name: 'Maintenance', icon: HardDrive, rows: [
      ['Design System', 'Preview the components used across ProTech OS', '/design', admin, 'UI'],
      ['Projects audit history', 'Review changes to project records', '/jobs/admin/audit', manages('projects'), 'log'],
      ['Photo archive', 'Review the CompanyCam photo transfer', '/admin/data-move/companycam', admin],
      ['Data move', 'Review legacy transfers and verification', '/admin/data-move', admin, 'migration imports'],
    ] },
  ];
  return bands.flatMap(([, keys]) => keys.flatMap(key => {
    const group = groups.find(g => g.key === key)!;
    const rows = group.rows.filter(r => r[3]);
    return rows.length ? [{ ...group, rows }] : [];
  }));
}

// Group only visible destinations. Keep search results ranked by title instead.
function sections(group: Group, filtering: boolean): [string, Row[]][] {
  if (filtering) return [['', group.rows]];
  const groups = new Map<string, Row[]>();
  for (const row of group.rows) {
    const href = row[2];
    let heading = '';
    switch (group.key) {
      case 'integrations':
        heading = href.includes('section=ai') || href.includes('openrouter') ? 'AI and research'
          : href.includes('section=') || href === '/protrack/settings' ? 'Accounts and services' : 'Overview';
        break;
      case 'finance':
        heading = href.includes('finance?') ? 'Client billing' : 'Accounts and pricing';
        break;
      case 'company':
        heading = href.startsWith('/admin/') ? 'Shared rules' : href.startsWith('/timeclock') ? 'Time and payroll' : 'App defaults';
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

const Reminders = loadApp(async () => ({ default: (await import('./money/invoices')).ReminderSettings }));
const PaymentOptions = loadApp(async () => ({ default: (await import('./money/payments')).PaymentSettingsCard }));

const bands = [
  ['Personal', ['personal', 'notifications']],
  ['Work', ['jobs', 'communications', 'finance', 'design']],
  ['Administration', ['company', 'access', 'integrations', 'activity', 'maintenance']],
] as const;

function destination(key: string) {
  if (key === 'activity') return '/activity/all';
  if (key === 'design') return '/rack-builder/devices';
  return '/settings/' + key;
}

function matches(groups: Group[], query: string) {
  const terms = query.trim().toLowerCase().split(/\s+/);
  const rank = ([name]: Row) => terms.every(t => name.toLowerCase().includes(t)) ? 0 : 1;
  return groups.map(g => ({ ...g, rows: g.rows.filter(([name, detail, href, , keys]) => {
    const admin = href.startsWith('/admin/') || href === '/job-settings' || href === '/design';
    const aliases = g.key === 'integrations' ? 'integrations connectors' : g.key === 'company' ? 'company defaults' : '';
    const text = [g.name, name, detail, keys, aliases, admin ? 'admin' : ''].join(' ').toLowerCase();
    return terms.every(t => text.includes(t));
  }).sort((a, b) => rank(a) - rank(b)) }))
    .filter(g => g.rows.length)
    .sort((a, b) => rank(a.rows[0]!) - rank(b.rows[0]!));
}

type Directory = { user: Me; groups: Group[]; current?: Group; results?: Group[]; section: string | null; openResult?: (href: string) => void };
const SettingsContext = createContext<Directory | null>(null);

// These screens also open as full workspaces outside Settings. Scope the
// split view to the history entry so normal module links retain full width.
const workspaces = new Set(['/accounting', '/rack-builder/devices', '/proposals/library', '/design']);
function settingsState(group: Group) { return { settingsGroup: group.key }; }

export function SettingsLayout({ user, location, children }: { user: Me; location: string; children: ReactNode }) {
  const state = useHistoryState<{ settingsGroup?: string } | null>();
  const path = location.replace(/\/$/, '');
  const section = new URLSearchParams(useSearch()).get('section');
  const hub = /^\/settings(?:\/|$)/.test(path);
  const groups = useMemo(() => settingsGroups(user), [user]);
  if (!hub && workspaces.has(path) && !state?.settingsGroup) return children;
  const target = path === '/jobs/settings' && !['jobs', 'materials', 'documents', 'lists'].includes(section ?? '') ? path + '?section=jobs'
    : section ? path + '?section=' + section : path;
  const exact = (g: Group) => g.rows.some(row => row[2] === target);
  const current = hub ? groups.find(g => g.key === path.split('/')[2])
    : groups.find(g => g.key === state?.settingsGroup && exact(g)) ?? groups.find(exact)
      ?? groups.find(g => g.rows.some(row => row[2] === path));
  if (!hub && !current) return children;
  return <SettingsFrame user={user} groups={groups} current={current} section={section}
    hub={hub} target={target}>{children}</SettingsFrame>;
}

function SettingsFrame({ user, groups, current, section, hub, target, children }: Directory & {
  hub: boolean; target: string; children: ReactNode;
}) {
  const phone = useIsPhone();
  const [search, setSearch] = useState('');
  const field = useRef<HTMLInputElement>(null);
  const rail = useRef<HTMLElement>(null);
  const directory = hub && current?.key !== 'notifications' && !(current?.key === 'finance' && current.rows.some(r => r[2] === target));
  const results = search.trim() ? matches(groups, search) : undefined;
  const active = current ?? groups[0]!;
  useLayoutEffect(() => {
    setSearch('');
    const nav = rail.current;
    const link = nav?.querySelector<HTMLElement>('[aria-current="page"]');
    if (nav && link) {
      const box = link.getBoundingClientRect(), bounds = nav.getBoundingClientRect();
      if (box.top < bounds.top || box.bottom > bounds.bottom) nav.scrollTop += box.top - bounds.top - bounds.height / 2;
    }
  }, [target, phone]);
  const searchField = <SearchField ref={field} inToolbar={phone} variant={phone ? 'embedded' : 'default'}
    className={phone ? 'flex-1' : 'w-full'} label="Search settings" data-testid="search-settings"
    value={search} onChange={event => setSearch(event.target.value)}
    onKeyDown={event => { if (event.key === 'Escape') setSearch(''); }}
    suffix={search && <Button type="button" variant="ghost" size="icon" aria-label="Clear search"
      className="absolute right-0 focus-visible:-outline-offset-3!"
      onClick={() => { setSearch(''); field.current?.focus({ preventScroll: true }); }}>
      <X aria-hidden />
    </Button>} />;
  const index = phone && !current && !results;
  function openResult(href: string) {
    setSearch('');
    const anchor = href.split('#')[1];
    if (!anchor) return;
    requestAnimationFrame(() => {
      const element = document.getElementById(anchor);
      element?.scrollIntoView({ block: 'nearest' });
      (element?.matches('button, input, select') ? element : element?.querySelector('button'))?.focus({ preventScroll: true });
    });
  }
  return <SettingsContext.Provider value={{ user, groups, current, results: directory ? results : undefined, section, openResult }}>
    <div className="mx-auto grid w-full min-w-0 max-w-7xl items-start gap-5 md:grid-cols-[minmax(0,14rem)_minmax(0,1fr)]"
      data-testid="settings-hub">
      {phone && directory && <PageTools searchWidth="wide" search={searchField} />}
      {(!phone || index) && <aside className="min-w-0 md:sticky md:top-[calc(var(--shell-header-height)+1rem)] md:flex md:max-h-[calc(100dvh-var(--shell-header-height)-var(--page-tools-height)-3rem)] md:flex-col md:gap-3">
        {!phone && <div className="shrink-0">{searchField}</div>}
        <nav aria-label="Settings categories" ref={rail} className="space-y-3 overflow-y-auto overscroll-contain">
          {results && !directory ? <SettingsRows groups={results} user={user} compact filtering /> :
            bands.map(([label, keys]) => {
              const items = groups.filter(g => keys.some(key => key === g.key));
              if (!items.length) return null;
              return <Group key={label} title={label} divided={phone} bodyClassName="md:p-1">
                {items.map(g => {
                  const selected = !phone && active.key === g.key;
                  const Icon = g.icon;
                  const expanded = selected && !directory && g.rows.length > 1 && g.key !== 'personal';
                  return <div key={g.key}>
                    <Link href={destination(g.key)} state={settingsState(g)} data-testid={'settings-' + g.key}
                      onClick={() => setSearch('')} aria-current={selected ? expanded ? 'location' : 'page' : undefined}
                      className={cn('flex min-w-0 items-center gap-2 px-2 py-2 text-sm md:rounded-lg max-md:gap-3 max-md:px-3 max-md:py-3',
                        selected ? 'bg-brand-soft font-semibold text-brand-ink' : 'font-medium hover:bg-accent')}>
                      <Icon aria-hidden className={cn('size-4 shrink-0', !selected && 'text-ink-muted')} />
                      <span className="min-w-0 flex-1">{g.name}</span>
                      {phone && <ChevronRight aria-hidden className="size-4 shrink-0 text-ink-muted" />}
                    </Link>
                    {expanded && <div className="ml-4 border-l border-line pl-2">
                      {g.rows.map(([title,, href]) => <Link key={href} href={href} state={settingsState(g)}
                        data-testid={projectTab(href)} aria-current={href === target ? 'page' : undefined}
                        className="block py-1.5 pr-1 text-small text-ink-muted hover:text-ink aria-[current=page]:font-semibold aria-[current=page]:text-brand-ink">
                        {title}
                      </Link>)}
                    </div>}
                  </div>;
                })}
              </Group>;
            })}
        </nav>
      </aside>}
      <div data-settings-content className={cn('min-w-0', index && 'hidden')}>{children}</div>
    </div>
  </SettingsContext.Provider>;
}

function projectTab(href: string) {
  const section = href.split('/jobs/settings?section=')[1];
  return section ? 'tab-' + (section === 'lists' ? 'dropdowns' : section) : undefined;
}

function SettingsRows({ groups, user, filtering, compact }: { groups: Group[]; user: Me; filtering: boolean; compact?: boolean }) {
  const { openResult } = useContext(SettingsContext)!;
  if (!groups.length) return <p role="status" className="px-2 py-4 text-small text-ink-muted">No matching settings. Try an app name or a shorter search.</p>;
  return <LayoutStack space="group">
    {groups.flatMap(g => sections(g, filtering).map(([heading, rows]) =>
      <Group key={g.key + heading} title={filtering ? g.name : heading}>
        {rows.map(([title, detail, href]) => href === '/settings/personal#iphone-lock' && !compact
          ? <IPhoneLock key={user.id} user={user} />
          : <Link className="flex min-w-0 items-center gap-3 px-3 py-2 hover:bg-accent focus-visible:bg-accent"
              href={href} state={settingsState(g)} key={href} onClick={() => openResult?.(href)}>
            <span className="min-w-0 flex-1 text-sm font-medium">{title}
              {!compact && <span className="block text-small font-normal text-ink-muted">{detail}</span>}
            </span>
            <ChevronRight className="size-4 shrink-0 text-ink-muted" aria-hidden />
          </Link>)}
      </Group>))}
  </LayoutStack>;
}

export function SettingsHub() {
  const { user, groups, current, results, section } = useContext(SettingsContext)!;
  const [, notification] = useRoute('/settings/notifications/:app');
  const phone = useIsPhone();
  const group = current ?? groups[0]!;
  const billing = group.key === 'finance' && group.rows.some(r => r[2] === '/settings/finance?section=' + section);
  const alerts = group.key === 'notifications';
  const title = billing ? section === 'payments' ? 'Payments and receipts' : 'Invoice reminders' : group.name;
  return <LayoutStack space="group" className="max-w-4xl">
    {phone && current && <ModuleTabs label="Settings categories" tabs={groups.map(({ key, name, icon }) => ({
      href: destination(key), label: name, icon, testId: 'settings-' + key,
    }))} />}
    {!alerts && <PageHeader title={!current || (!phone && !billing) ? 'Settings' : title} />}
    {!phone && !alerts && !billing && <h2 className="text-title font-semibold">{results ? 'Search results' : title}</h2>}
    {phone && !current && !results ? null : results ? <SettingsRows groups={results} user={user} filtering />
      : alerts ? <NotificationSettingsPage key={notification?.app ?? 'index'} module={notification?.app} />
      : billing ? (section === 'payments' ? <PaymentOptions /> : <Reminders admin={user.isAdmin} />)
      : group.key === 'personal' ? <PersonalPreferences user={user} />
      : <SettingsRows groups={[group]} user={user} filtering={false} />}
  </LayoutStack>;
}
