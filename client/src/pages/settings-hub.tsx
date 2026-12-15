import { useState } from 'react';
import { Link, useRoute } from 'wouter';
import {
  Bell, Boxes, Building2, ChevronLeft, ChevronRight, CircleDollarSign, HardDrive,
  MessagesSquare, MonitorSmartphone, PencilRuler, Search, SlidersHorizontal, Users, X,
} from 'lucide-react';
import { useAuth } from '@/hooks/use-auth';
import { useTheme } from '@/hooks/use-theme';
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
      ['Appearance', 'Light, dark or match this device', '/settings/personal', true, 'theme display'],
      ['My account', 'Sign-in and password guidance', '/account', true, 'Google login'],
      ['Notifications', 'Personal alerts and push on this device', '/notifications', true, 'phone categories'],
    ] },
    { key: 'access', name: 'People and access', icon: Users, rows: [
      ['Users', 'Invite team members and assign roles', '/admin/users', admin],
      ['Roles', 'Access to apps, files and company tools', '/admin/roles', admin, 'permissions'],
      ['Bot tokens', 'Manage OS credentials and review activity', '/admin/tokens', admin, 'MCP GrokBot Projects'],
    ] },
    { key: 'company', name: 'Company defaults', icon: Building2, rows: [
      ['Business rules', 'Shared policies, routing and timing', '/admin/business-rules', admin, 'vendors purchase orders ship to'],
      ['Automations', admin ? 'Company workflows and schedules' : 'View company workflows and schedules', '/admin/automations', admin || manages('projects')],
      ['Proposal branding', 'Business details, logo and workspace export', '/proposals/settings', has('proposals'), 'Proposals logo company identity'],
      ['Timeclock', 'Clock preferences and team rules by role', '/timeclock/settings', has('timeclock'), 'time clock leave calendar digest'],
      ['Parking tickets', 'Vehicles and approval policy', '/parking-tickets/settings', manages('parkingtickets')],
    ] },
    { key: 'jobs', name: 'Jobs and materials', icon: Boxes, rows: [
      ['Job settings', 'Shared by Customers and Projects · van checklist and messages', '/job-settings', jobs, 'CRM sundries'],
      ['Project defaults', 'Calendar lookup, scope and technician checklists', '/jobs/settings?section=jobs', has('projects'), 'Projects AI'],
      ['Materials and tracking', 'Projects · Inventory deductions and ProTrack sync', '/jobs/settings?section=materials', has('projects'), 'stock package tracking reservations'],
      ['Documents and manuals', 'Projects · uploads, matching and reports', '/jobs/settings?section=documents', has('projects'), 'PDF export'],
      ['Project lists', 'Projects · vendors, statuses and pickup locations', '/jobs/settings?section=lists', has('projects'), 'dropdowns systems category item types'],
      ['Inventory', manages('inventory') ? 'Stock rules and CSV export' : 'Stock rules and access', '/inventory/settings', has('inventory'), 'CSV reserved'],
      ['ProTrack', 'Package labels, photo requirements and email scans', '/protrack/settings', has('protrack'), 'Gmail mailbox package tracking alerts'],
      ['Purchasing', 'Order limits, price tolerance and returns', '/purchasing/settings', admin && has('purchasing'), 'approval'],
    ] },
    { key: 'communications', name: 'Communications', icon: MessagesSquare, rows: [
      ['Job messages', 'Customers and Projects · confirmations and follow-ups', '/job-settings?section=messages', jobs && admin, 'wifi SMS reviews reminders'],
      ['Auto SMS', 'Text schedules, approval mode and opt-outs', '/auto-sms/settings', has('autosms'), 'appointments ClickSend'],
      ['Sign', 'Document sender, reminders, expiry and branding', '/sign/settings', has('sign'), 'signature email'],
      ['Client portal', 'Client channels and sign-off reminders', '/admin/integrations?section=client-portal', admin, 'proposals SMS'],
    ] },
    { key: 'finance', name: 'Finance', icon: CircleDollarSign, rows: [
      ['Accounting', 'QuickBooks connection and mappings', '/accounting', finance, 'invoices QBO'],
      ['Invoices', 'Invoice defaults and overdue reminders', '/invoices', finance],
      ['Proposal library', 'Rates, payment schedules and service plans', '/proposals/library', has('proposals'), 'Proposals labor milestones'],
    ] },
    { key: 'integrations', name: 'Integrations and devices', icon: MonitorSmartphone, rows: [
      ['Connected services', 'Phone, meetings, Slack and shared accounts', '/admin/integrations', admin, 'JustCall Fireflies Plaud'],
      ['Google Calendar', 'Shared calendar access for OS workflows', '/admin/integrations?section=google_calendar', admin, 'Projects Auto SMS Timeclock'],
      ['AI availability', 'Shared provider status for supported apps', '/admin/integrations?section=ai', admin, 'Claude Anthropic Projects Parking consultations'],
      ['Mission Control', 'Set up and revoke shared screens', '/mission-control/settings', manages('missioncontrol'), 'TV devices display'],
    ] },
    { key: 'design', name: 'Design defaults', icon: PencilRuler, rows: [
      ['Rack Builder', 'Open Rack rules in the device library for spacing and weight checks', '/rack-builder/devices', manages('rackbuilder'), 'vent gap heavy gear'],
    ] },
    { key: 'maintenance', name: 'Maintenance', icon: HardDrive, rows: [
      ['Design system', 'Preview the components used across ProTech OS', '/design', admin, 'UI'],
      ['Data move', 'Review legacy transfers and verification', '/admin/data-move', admin, 'migration imports'],
      ['CompanyCam connection', 'Legacy photo transfer tools and connection status', '/admin/integrations?section=companycam', admin, 'Photos migration'],
      ['Projects audit history', 'Review changes to project records', '/jobs/admin/audit', manages('projects'), 'log'],
    ] },
  ];
  return groups.map(g => ({ ...g, rows: g.rows.filter(r => r[3]) })).filter(g => g.rows.length);
}

function Appearance() {
  const { choice, setChoice } = useTheme();
  return <div className="px-3.5 py-3">
    <p className="mb-2 text-sm font-medium">Appearance <span className="text-xs font-normal text-ink-muted">· This device</span></p>
    <div className="flex gap-1 rounded-xl bg-muted p-1" role="group" aria-label="Appearance">
      {(['light', 'dark', 'system'] as const).map((mode, i) => (
        <button key={mode} type="button" className="min-h-9 flex-1 rounded-lg text-[13px] font-medium aria-pressed:bg-surface aria-pressed:shadow-sm"
          aria-pressed={choice === mode} onClick={() => setChoice(mode)}>{['Light','Dark','Match device'][i]}</button>
      ))}
    </div>
  </div>;
}

const rowStyle = 'flex min-h-12 items-center gap-3 px-3.5 py-2.5 transition-colors hover:bg-accent focus-visible:bg-accent aria-[current=page]:bg-brand-soft';
const panel = 'divide-y divide-line overflow-hidden rounded-2xl border border-line bg-surface shadow-sm';

export function SettingsHub() {
  const { user } = useAuth();
  const [, params] = useRoute('/settings/:group');
  const [search, setSearch] = useState('');
  if (!user) return null;
  const groups = settingsGroups(user);
  const current = groups.find(g => g.key === params?.group);
  const terms = search.toLowerCase().trim().split(/\s+/);
  const filtering = !!search.trim();
  const results = filtering ? groups.map(g => ({ ...g, rows: g.rows.filter(([name, detail, href, , keys]) => {
    // Keep the former sidebar destinations findable by their old group name.
    const admin = href.startsWith('/admin/') || href === '/job-settings' || href === '/design';
    const text = [g.name, name, detail, keys, admin ? 'admin' : ''].join(' ').toLowerCase();
    return terms.every(t => text.includes(t));
  }) })).filter(g => g.rows.length) : [current ?? groups[0]!];
  return <div className="mx-auto max-w-4xl space-y-4" data-testid="settings-hub">
    {current && <Link href="/settings" className="-ml-1 inline-flex min-h-9 items-center text-sm text-brand-ink md:hidden" onClick={() => setSearch('')}>
      <ChevronLeft className="size-4" /> Settings
    </Link>}
    <h1 className="font-heading text-[24px] font-semibold leading-7 tracking-tight">
      <span className="md:hidden">{current?.name ?? 'Settings'}</span><span className="hidden md:inline">Settings</span>
    </h1>
    <div className="flex items-center gap-2 rounded-xl border border-line bg-surface px-3 focus-within:ring-2 focus-within:ring-primary/40">
      <Search aria-hidden className="size-4 shrink-0 text-ink-muted" />
      <input type="search" aria-label="Search settings" data-testid="search-settings" placeholder="Search settings or apps"
        value={search} onChange={e => setSearch(e.target.value)} className="h-10 min-w-0 flex-1 bg-transparent text-sm outline-none! [&::-webkit-search-cancel-button]:hidden"/>
      {search && <button type="button" aria-label="Clear search" className="-mr-2 grid size-9 place-items-center" onClick={() => setSearch('')}><X className="size-4" /></button>}
    </div>
    <div className={cn('grid items-start gap-5', !filtering && 'md:grid-cols-[17.5rem_minmax(0,1fr)]')}>
      {!filtering && <nav aria-label="Settings categories" className={cn(panel, current && 'hidden md:block')}>
        {groups.map(({ key, icon: Icon, name }) => <Link key={key} href={'/settings/' + key} data-testid={'settings-' + key}
          aria-current={(current ?? groups[0])?.key === key ? 'page' : undefined}
          className={cn(rowStyle, !current && 'max-md:aria-[current=page]:bg-transparent')}>
          <span className="grid size-8 shrink-0 place-items-center rounded-[10px] bg-brand-soft text-brand-ink"><Icon className="size-[18px]" /></span>
          <span className="min-w-0 flex-1 text-sm font-medium">{name}</span>
          <ChevronRight className="size-4 shrink-0 text-ink-muted"/>
        </Link>)}
      </nav>}
      <div className={cn('min-w-0 space-y-4', !current && !filtering && 'hidden md:block')}>
        {results.map(g => <section key={g.key}>
          <h2 className={cn('mb-2 px-1 text-sm font-semibold text-ink-muted', !filtering && 'hidden md:block')}>{g.name}</h2>
          <div className={panel}>
            {g.rows.map(([title, detail, href]) => href === '/settings/personal' && !filtering ? <Appearance key={href}/> :
              <Link className={rowStyle} href={href} key={href} onClick={() => setSearch('')}>
                <span className="min-w-0 flex-1 text-sm font-medium">{title}
                  <span className="mt-0.5 block text-xs font-normal leading-4 text-ink-muted">{detail}</span>
                </span>
                <ChevronRight className="size-4 shrink-0 text-ink-muted"/>
              </Link>)}
          </div>
        </section>)}
        {!results.length && <p role="status" className="py-6 text-center text-sm text-ink-muted">No matching settings. Try an app name or a shorter search.</p>}
      </div>
    </div>
  </div>;
}
