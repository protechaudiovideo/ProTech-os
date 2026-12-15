// Every app the person can open, grouped as the sidebar groups them, each with its icon, name and one line on what
// it is for, and the open inbox count (D-51). One component for the phone's two app lists, so they never differ:
//  - the Apps page (/more, the OS bar's Apps tab), test ids more-*;
//  - the side panel (AppsPanel.tsx: swipe in from the left edge, or the header's menu button), test ids nav-*.
// Desktop keeps the sidebar (AppShell.tsx), built from the same model (nav-model.ts buildNav).
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useLocation } from 'wouter';
import { Bell, LogOut, UserCog } from 'lucide-react';
import type { ComponentType } from 'react';
import { ListGroup, ListRow, StatusBadge, toneClasses, type StatusTone } from '@/components/ds';
import { cn } from '@/lib/utils';
import { useAuth } from '@/hooks/use-auth';
import { post } from '@/lib/api';
import type { ModuleWithLevel } from '@/lib/types';
import { ModuleIcon } from './ModuleIcon';
import { DESIGN_SYSTEM_ITEM, SETTINGS_ITEM, buildNav, isNavActive, type NavItem } from './nav-model';

export type AppDirectoryVariant = 'page' | 'panel';

/** The row's test id: the sidebar's own (nav-*) in the panel, more-* on the Apps page. */
export const directoryTestId = (variant: AppDirectoryVariant, testId: string) => (variant === 'page' ? `more-${testId.replace(/^nav-/, '')}` : testId);

function NavIcon({ icon, className }: { icon: NavItem['icon']; className?: string }) {
  if (typeof icon === 'string') return <ModuleIcon name={icon} className={className} />;
  const Icon = icon;
  return <Icon className={className} />;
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
  const descriptions = new Map(allModules.map((m) => [m.key, m.description]));
  // Origin and KGEAR are one calculator entry; its description names the engines (module-nav.ts).
  const calculator = allModules.filter((m) => m.key === 'origin' || m.key === 'kgear').map((m) => m.name.replace(' Calculator', '')).join(' or ');
  if (calculator) descriptions.set('calculator', `Speakers and amplifier matching: ${calculator}`);
  const id = (testId: string) => directoryTestId(variant, testId);
  const prefix = variant === 'page' ? 'more' : 'panel';
  const panel = variant === 'panel';

  // Small 28px icon tiles and tight rows (Ben, Dec 14): the same rows on the page and in the panel.
  const lead = (Icon: ComponentType<{ className?: string }>, tone: StatusTone = 'info') => (
    <span aria-hidden className={cn('flex size-7 shrink-0 items-center justify-center rounded-lg', toneClasses[tone])}><Icon className="size-4" /></span>
  );
  const iconOf = (item: NavItem) => (props: { className?: string }) => <NavIcon icon={item.icon} {...props} />;
  const row = 'gap-3 py-2';
  // In the panel the app you are in is marked, and a tap on it only closes the panel (AppShell closes it on navigation).
  const selected = (item: NavItem) => panel && isNavActive(item, location);
  return (
    <div className={className} data-testid={`${prefix}-app-directory`}>
      {groups.map((g) => (
        <ListGroup key={g.key} title={g.label ?? undefined} className={g.label ? undefined : 'mt-2'} testId={`${prefix}-group-${g.key.toLowerCase().replace(/[^a-z]+/g, '-')}`}>
          {/* The panel has Settings beside the account. The bookmarked Apps page keeps its row. */}
          {g.items.filter((item) => item.href !== DESIGN_SYSTEM_ITEM.href && (!panel || item.key !== SETTINGS_ITEM.key)).map((item) => (
            <ListRow
              key={item.key}
              href={item.href}
              lead={lead(iconOf(item))}
              className={row}
              title={item.label}
              meta={item.description ?? descriptions.get(item.key)}
              selected={selected(item)}
              onClick={onPick}
              end={item.count === 'inbox' && (inbox?.open ?? 0) > 0 ? <StatusBadge tone="warn" testId={`${prefix}-inbox-count`}>{inbox!.open} open</StatusBadge> : undefined}
              testId={id(item.testId)}
            />
          ))}
        </ListGroup>
      ))}
      <ListGroup title="You" testId={`${prefix}-group-you`}>
        <ListRow href="/notifications" lead={lead(Bell, 'neutral')} className={row} title="Notifications" meta="What ProTech OS told you, and how it reaches you" selected={panel && location === '/notifications'} onClick={onPick} testId={id('nav-notifications')} />
        {/* The panel has its own account row at the bottom (AppsPanel), always in reach. */}
        {!panel && <ListRow href="/account" lead={lead(UserCog, 'neutral')} className={row} title="Account" meta={user.email} testId={id('nav-account')} />}
        <ListRow href={DESIGN_SYSTEM_ITEM.href} lead={lead(iconOf(DESIGN_SYSTEM_ITEM), 'neutral')} className={row} title="Design system" meta={DESIGN_SYSTEM_ITEM.description} selected={selected(DESIGN_SYSTEM_ITEM)} onClick={onPick} testId={id(DESIGN_SYSTEM_ITEM.testId)} />
        {!panel && <ListRow onClick={signOut} lead={lead(LogOut, 'danger')} className={row} title="Sign out" chevron={false} testId={id('nav-sign-out')} />}
      </ListGroup>
    </div>
  );
}
