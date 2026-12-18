// Every app the person can open, grouped as the sidebar groups them, each with its icon, name and one line on what
// it is for, and the open inbox count (D-51). One component for the phone's two app lists, so they never differ:
//  - the Apps page (/more, the OS bar's Apps tab), test ids more-*;
//  - the side panel (AppsPanel.tsx: swipe in from the left edge, or the header's menu button), test ids nav-*.
// Desktop keeps the sidebar (AppShell.tsx), built from the same model (nav-model.ts buildNav).
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useLocation } from 'wouter';
import { Bell, ChevronRight, LogOut, UserCog } from 'lucide-react';
import { useId, useState, type ComponentType, type ReactNode } from 'react';
import { ListGroup, ListRow, StatusBadge, toneClasses, type StatusTone } from '@/components/ds';
import { cn } from '@/lib/utils';
import { useAuth } from '@/hooks/use-auth';
import { post } from '@/lib/api';
import type { ModuleWithLevel } from '@/lib/types';
import { ModuleIcon } from './ModuleIcon';
import { DESIGN_SYSTEM_ITEM, SETTINGS_ITEM, buildNav, isNavActive, type NavItem } from './nav-model';

export type AppDirectoryVariant = 'page' | 'panel';

const directoryHints: Record<string, string> = {
  calculator: 'Match speakers and amplifiers', protrack: 'Packages and returns',
  intake: 'Site questionnaires',
  sign: 'Send and track signatures', inbox: 'Decisions and requests',
  rackbuilder: 'Plan equipment placement', timeclock: 'Hours and time off',
};

const drawerHints: Record<string, string> = {
  ...directoryHints,
  today: 'Schedule and daily highlights',
  inbox: 'Review requests',
  'my-day': 'Your jobs and what to bring',
  crm: 'Contacts and properties',
  proposals: 'Opportunities and quotes',
  projects: 'Job details and materials',
  photos: 'Photos by project and date',
  inventory: 'Stock levels and locations',
  purchasing: 'Orders and approvals',
  autosms: 'Appointment reminders',
  service: 'Service requests and repairs',
  drive: 'Shared folders and documents',
  parkingtickets: 'Fines and payment status',
  onboarding: 'Training and sign-offs',
  layout: 'Place devices and draw cables',
  balances: 'Bank and supplier balances',
  invoices: 'Client invoices and balances',
  payments: 'Card and bank payments',
  accounting: 'Books and reports',
};

/** The row's test id: the sidebar's own (nav-*) in the panel, more-* on the Apps page. */
export const directoryTestId = (variant: AppDirectoryVariant, testId: string) => (variant === 'page' ? `more-${testId.replace(/^nav-/, '')}` : testId);

function NavIcon({ icon, className }: { icon: NavItem['icon']; className?: string }) {
  if (typeof icon === 'string') return <ModuleIcon name={icon} className={className} />;
  const Icon = icon;
  return <Icon className={className} />;
}

/** Only the phone drawer has collapsible sections. Keep unlabelled shortcuts in reach. */
function DrawerGroup({ title, testId, storageKey, children }: {
  title?: string; testId: string; storageKey: string; children: ReactNode;
}) {
  const listId = useId();
  const [collapsed, setCollapsed] = useState(() => {
    try { return !!title && localStorage.getItem(storageKey) === 'collapsed'; }
    catch { return false; }
  });
  const expanded = !title || !collapsed;
  function toggle() {
    setCollapsed(!collapsed);
    try {
      if (collapsed) localStorage.removeItem(storageKey);
      else localStorage.setItem(storageKey, 'collapsed');
    } catch { /* The disclosure still works when storage is unavailable. */ }
  }
  return (
    <section className="mt-1 min-w-0" data-testid={testId}>
      {title && (
        <h2>
          <button
            type="button"
            className="flex min-h-11! w-full items-center justify-between px-1 text-small font-semibold text-ink-muted hover:text-ink focus-visible:outline-2 focus-visible:outline-brand"
            aria-expanded={expanded}
            aria-controls={listId}
            onClick={toggle}
          >
            {title}
            <ChevronRight aria-hidden className={cn('size-4 motion-safe:transition-transform', expanded && 'rotate-90')} />
          </button>
        </h2>
      )}
      <ul data-glass-off="" id={listId} hidden={!expanded}>{children}</ul>
    </section>
  );
}

/** Signs out and goes to the sign-in page. */
export function useSignOut() {
  const qc = useQueryClient();
  const [, navigate] = useLocation();
  return async () => {
    await post('/api/auth/logout');
    qc.clear();
    navigate('/login');
  };
}

/** `onPick`: a row was tapped (the panel closes, also when the row is the page you are on). */
export function AppDirectory({ variant, className, onPick }: { variant: AppDirectoryVariant; className?: string; onPick?: () => void }) {
  const { user } = useAuth();
  const [location] = useLocation();
  const signOut = useSignOut();
  const { data: allModules = [] } = useQuery<ModuleWithLevel[]>({ queryKey: ['/api/modules'] });
  const inboxUser = !!user && (user.access.missioncontrol ?? 'none') !== 'none';
  const { data: inbox } = useQuery<{ open: number }>({ queryKey: ['/api/inbox/count'], refetchInterval: 60_000, enabled: inboxUser });
  if (!user) return null;
  const groups = buildNav(user, allModules);
  const id = (testId: string) => directoryTestId(variant, testId);
  const prefix = variant === 'page' ? 'more' : 'panel';
  const panel = variant === 'panel';

  const Group = panel ? DrawerGroup : ListGroup;
  const lead = (Icon: ComponentType<{ className?: string }>, tone: StatusTone = 'info') => (
    panel ? (
      <span aria-hidden className="shrink-0 text-brand"><Icon className="size-5" /></span>
    ) : <span aria-hidden className={cn('flex size-7 shrink-0 items-center justify-center rounded-lg', toneClasses[tone])}><Icon className="size-4" /></span>
  );
  const iconOf = (item: NavItem) => (props: { className?: string }) => <NavIcon icon={item.icon} {...props} />;
  const row = panel ? {
    compact: true,
    chevron: false,
    className: 'px-1 aria-[current=page]:bg-transparent aria-[current=page]:[&_.text-ink]:text-brand-ink',
  } : { className: 'py-2' };
  // In the panel the app you are in is marked, and a tap on it only closes the panel (AppShell closes it on navigation).
  const selected = (item: NavItem) => panel && isNavActive(item, location);
  return (
    <div key={user.id} className={className} data-testid={`${prefix}-app-directory`}>
      {groups.map((g) => (
        <Group
          key={g.key}
          storageKey={`protech:drawer:${user.id}:${g.key}`}
          title={g.items.length === 1 && (!panel || g.label === g.items[0].label) ? undefined : g.label ?? undefined}
          className={!g.label ? 'mt-2' : undefined}
          testId={`${prefix}-group-${g.key.toLowerCase().replace(/[^a-z]+/g, '-')}`}
        >
          {/* The panel has Settings beside search. The bookmarked Apps page keeps its row. */}
          {g.items.filter((item) => item.href !== DESIGN_SYSTEM_ITEM.href && (!panel || item.key !== SETTINGS_ITEM.key)).map((item) => (
            <ListRow
              key={item.key}
              href={item.href}
              lead={lead(iconOf(item))}
              {...row}
              title={item.label}
              meta={panel ? drawerHints[item.key] ?? item.description ?? allModules.find(m => m.key === item.key)?.description : directoryHints[item.key]}
              selected={selected(item)}
              onClick={onPick}
              end={item.count === 'inbox' && (inbox?.open ?? 0) > 0 ? <StatusBadge tone="warn" testId={`${prefix}-inbox-count`}>{inbox!.open} open</StatusBadge> : undefined}
              testId={id(item.testId)}
            />
          ))}
        </Group>
      ))}
      <Group title="You" storageKey={`protech:drawer:${user.id}:you`} testId={`${prefix}-group-you`}>
        <ListRow href="/notifications" lead={lead(Bell, 'neutral')} {...row} title="Notifications" meta={panel ? 'Alerts and preferences' : 'What ProTech OS told you, and how it reaches you'} selected={panel && location === '/notifications'} onClick={onPick} testId={id('nav-notifications')} />
        {/* In the panel, My account is available through Settings. */}
        {!panel && <ListRow href="/account" lead={lead(UserCog, 'neutral')} {...row} title="My Profile" meta={user.email} testId={id('nav-account')} />}
        <ListRow href={DESIGN_SYSTEM_ITEM.href} lead={lead(iconOf(DESIGN_SYSTEM_ITEM), 'neutral')} {...row} title={DESIGN_SYSTEM_ITEM.label} meta={panel ? 'Styles and components' : DESIGN_SYSTEM_ITEM.description} selected={selected(DESIGN_SYSTEM_ITEM)} onClick={onPick} testId={id(DESIGN_SYSTEM_ITEM.testId)} />
        {!panel && <ListRow onClick={signOut} lead={lead(LogOut, 'danger')} {...row} title="Sign out" chevron={false} testId={id('nav-sign-out')} />}
      </Group>
    </div>
  );
}
