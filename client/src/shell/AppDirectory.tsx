// One permission-aware directory for the left rail, the drawer and the bookmarked Apps page.
// Desktop keeps compact labels and tooltips. The drawer uses the same sections, links and active state with hints.
import { Button } from '@/components/ui/button';
import './navigation.css';
import { Link, useLocation } from 'wouter';
import { SidebarMenuButton, useSidebar } from '@/components/ui/sidebar';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Bell, ChevronRight, LogOut, UserCog } from 'lucide-react';
import { useId, useState, type ReactNode } from 'react';
import { ListGroup, ListRow, StatusBadge, toneClasses } from '@/components/ds';
import { cn } from '@/lib/utils';
import { useAuth } from '@/hooks/use-auth';
import { post } from '@/lib/api';
import type { ModuleWithLevel } from '@/lib/types';
import { ModuleIcon } from './ModuleIcon';
import { DESIGN_SYSTEM_ITEM, SETTINGS_ITEM, buildNav, isNavActive, type NavItem } from './nav-model';

export type AppDirectoryVariant = 'page' | 'panel' | 'sidebar';

const directoryHints: Record<string, string> = {
  conduit: 'Check cable fill and count pieces',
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

export function SidebarAvatar({ name }: { name: string }) {
  const initials = name.trim().split(/\s+/).slice(0, 2).map(part => part[0]).join('').toUpperCase();
  return <span aria-hidden className="os-avatar flex size-8 shrink-0 items-center justify-center rounded-full text-xs font-semibold">{initials}</span>;
}

export function DesktopDirectory() {
  const { state } = useSidebar();
  return <AppDirectory variant="sidebar" rail={state === 'collapsed'} />;
}

/** The rail always exposes every shortcut. Returning to labels restores each section's preference. */
function DirectorySection({ title, testId, storageKey, children, rail }: {
  title?: string; testId: string; storageKey: string; children: ReactNode; rail: boolean;
}) {
  const listId = useId();
  const [collapsed, setCollapsed] = useState(() => {
    try { return !!title && localStorage.getItem(storageKey) === 'collapsed'; }
    catch { return false; }
  });
  const expanded = rail || !title || !collapsed;
  function toggle() {
    setCollapsed(!collapsed);
    try {
      if (collapsed) localStorage.removeItem(storageKey);
      else localStorage.setItem(storageKey, 'collapsed');
    } catch { /* The disclosure still works when storage is unavailable. */ }
  }
  return (
    <section className="os-directory-section" data-testid={testId}>
      {title && !rail && (
        <h2>
          <Button surface="row"
            type="button"
            className="os-section-button text-ink-muted"
            aria-expanded={expanded}
            aria-controls={listId}
            onClick={toggle}
          >
            {title}
            <span aria-hidden className="os-rule h-px flex-1" />
            <ChevronRight aria-hidden className={cn('size-3.5 motion-safe:transition-transform', expanded && 'rotate-90')} />
          </Button>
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
    window.dispatchEvent(new Event('protech:messages-logout'));
    qc.clear();
    navigate('/login');
  };
}

const notifications: NavItem = {
  key: 'notifications', href: '/notifications', label: 'Notifications', icon: Bell, testId: 'nav-notifications',
  paths: ['/notifications'], description: 'Recent alerts',
};

/** Selecting the current destination also dismisses the drawer. */
export function AppDirectory({ variant, className, onPick, rail = false }: {
  variant: AppDirectoryVariant; className?: string; onPick?: () => void; rail?: boolean;
}) {
  const { user } = useAuth();
  const [location] = useLocation();
  const signOut = useSignOut();
  const { data: allModules = [] } = useQuery<ModuleWithLevel[]>({ queryKey: ['/api/modules'] });
  const inboxUser = !!user && (user.access.missioncontrol ?? 'none') !== 'none';
  const { data: inbox } = useQuery<{ open: number }>({ queryKey: ['/api/inbox/count'], refetchInterval: 60_000, enabled: inboxUser });
  if (!user) return null;
  const groups = buildNav(user, allModules);
  const open = inbox?.open ?? 0;
  const id = (testId: string) => directoryTestId(variant, testId);
  const slug = (key: string) => key.toLowerCase().replace(/[^a-z]+/g, '-');

  // Keep the standalone Apps page's list and account actions. It has no pinned account footer.
  if (variant === 'page') {
    const icon = (name: NavItem['icon'], tone: 'neutral' | 'info' | 'danger' = 'info') => (
      <span aria-hidden className={cn('flex size-7 shrink-0 items-center justify-center rounded-lg', toneClasses[tone])}>
        <NavIcon icon={name} className="size-4" />
      </span>
    );
    return (
      <div key={user.id} className={className} data-testid="more-app-directory">
        {groups.map(g => (
          <ListGroup key={g.key} title={g.items.length === 1 ? undefined : g.label ?? undefined}
            className={!g.label ? 'mt-2' : undefined} testId={`more-group-${slug(g.key)}`}>
            {g.items.filter(item => item.href !== DESIGN_SYSTEM_ITEM.href).map(item => (
              <ListRow key={item.key} className="py-2" href={item.href} lead={icon(item.icon)} title={item.label}
                meta={directoryHints[item.key]} testId={id(item.testId)} onClick={onPick}
                end={item.count === 'inbox' && open > 0 ? <StatusBadge tone="warn" testId="more-inbox-count">{open} open</StatusBadge> : undefined} />
            ))}
          </ListGroup>
        ))}
        <ListGroup title="You" testId="more-group-you">
          <ListRow href="/notifications" className="py-2" lead={icon(Bell, 'neutral')} title="Notifications" meta="Recent alerts and unread messages" onClick={onPick} testId={id('nav-notifications')} />
          <ListRow href="/account" className="py-2" lead={icon(UserCog, 'neutral')} title="My Profile" meta={user.email} onClick={onPick} testId={id('nav-account')} />
          <ListRow href={DESIGN_SYSTEM_ITEM.href} className="py-2" lead={icon(DESIGN_SYSTEM_ITEM.icon, 'neutral')} title={DESIGN_SYSTEM_ITEM.label} meta={DESIGN_SYSTEM_ITEM.description} onClick={onPick} testId={id(DESIGN_SYSTEM_ITEM.testId)} />
          <ListRow onClick={signOut} className="py-2" lead={icon(LogOut, 'danger')} title="Sign out" chevron={false} testId={id('nav-sign-out')} />
        </ListGroup>
      </div>
    );
  }

  const panel = variant === 'panel';
  if (panel) groups.push({ key: 'you', label: 'You', items: [notifications, DESIGN_SYSTEM_ITEM] });
  return (
    <nav key={user.id} className={cn('os-directory', className)} aria-label="Applications"
      data-layout={rail ? 'rail' : variant} data-testid={`${variant}-app-directory`}>
      {groups.map(g => {
        const items = g.items.filter(item => item.key !== SETTINGS_ITEM.key && (g.key === 'you' || item.href !== DESIGN_SYSTEM_ITEM.href));
        if (!items.length) return null;
        return (
          <DirectorySection key={g.key} rail={rail}
            storageKey={`protech:${panel ? 'drawer' : 'sidebar'}:${user.id}:${g.key}`}
            title={items.length === 1 && g.label === items[0].label ? undefined : g.label ?? undefined}
            testId={`${variant}-group-${slug(g.key)}`}>
            {items.map(item => {
              const selected = isNavActive(item, location);
              const count = item.count === 'inbox' ? open : 0;
              const hint = drawerHints[item.key] ?? item.description ?? allModules.find(m => m.key === item.key)?.description;
              const link = (
                <Link href={item.href} data-action-surface="directory-row" className="os-app-link" data-testid={item.testId}
                  aria-current={selected ? 'page' : undefined} onClick={onPick}>
                  <span aria-hidden className="os-app-icon"><NavIcon icon={item.icon} /></span>
                  <span className={rail ? 'sr-only' : 'min-w-0 flex-1'}>
                    <span className="os-app-name block truncate">{item.label}</span>
                    {panel && hint && <span className="os-app-hint block truncate">{hint}</span>}
                  </span>
                  {count > 0 && <span className={rail ? 'sr-only' : 'os-app-count'}
                    data-testid={panel ? 'panel-inbox-count' : 'badge-inbox-count'}>
                    {panel ? `${count} open` : count > 99 ? '99+' : count}
                  </span>}
                </Link>
              );
              return (
                <li key={item.key}>
                  {panel ? link : (
                    <SidebarMenuButton asChild isActive={selected} tooltip={count > 0 ? `${item.label} (${count})` : item.label}>
                      {link}
                    </SidebarMenuButton>
                  )}
                </li>
              );
            })}
          </DirectorySection>
        );
      })}
    </nav>
  );
}
