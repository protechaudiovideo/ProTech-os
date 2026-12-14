// More (D-45, UI-044): the phone tab bar's fifth tab. Everything the person can open, grouped as the sidebar groups
// it (nav-model.ts buildNav), as design-system list rows, then their own pages (notifications, account, the design
// system) and Sign out. Works on desktop too (/more), where the sidebar already shows the same list.
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useLocation } from 'wouter';
import { Bell, LogOut, UserCog } from 'lucide-react';
import type { ComponentType } from 'react';
import { ListGroup, ListRow, PageHeader, StatusBadge, toneClasses, type StatusTone } from '@/components/ds';
import { cn } from '@/lib/utils';
import { useAuth } from '@/hooks/use-auth';
import { post } from '@/lib/api';
import type { ModuleWithLevel } from '@/lib/types';
import { DESIGN_SYSTEM_ITEM, buildNav, type NavItem } from '@/shell/nav-model';
import { NavItemIcon } from '@/shell/AppShell';

const moreTestId = (item: NavItem) => `more-${item.testId.replace(/^nav-/, '')}`;

export function MorePage() {
  const { user } = useAuth();
  const qc = useQueryClient();
  const [, navigate] = useLocation();
  const { data: allModules = [] } = useQuery<ModuleWithLevel[]>({ queryKey: ['/api/modules'] });
  const inboxUser = !!user && (user.access.missioncontrol ?? 'none') !== 'none';
  const { data: inbox } = useQuery<{ open: number }>({ queryKey: ['/api/inbox/count'], refetchInterval: 60_000, enabled: inboxUser });
  if (!user) return null;
  const groups = buildNav(user, allModules);
  const descriptions = new Map(allModules.map((m) => [m.key, m.description]));
  // Origin and KGEAR are one calculator entry; its description names the engines (module-nav.ts).
  const calculator = allModules.filter((m) => m.key === 'origin' || m.key === 'kgear').map((m) => m.name.replace(' Calculator', '')).join(' or ');
  if (calculator) descriptions.set('calculator', `Speakers and amplifier matching: ${calculator}`);

  async function signOut() {
    await post('/api/auth/logout');
    qc.clear();
    navigate('/login');
  }

  const icon = (item: NavItem) => (props: { className?: string }) => <NavItemIcon icon={item.icon} {...props} />;
  // Small 28px icon tiles and tighter rows (Ben, Dec 14): same rows, lighter list.
  const lead = (Icon: ComponentType<{ className?: string }>, tone: StatusTone = 'info') => (
    <span aria-hidden className={cn('flex size-7 shrink-0 items-center justify-center rounded-lg', toneClasses[tone])}><Icon className="size-4" /></span>
  );
  const row = 'gap-3 py-2';
  return (
    <div className="mx-auto max-w-2xl" data-testid="page-more">
      <PageHeader title="More" description={`${user.name} · ${user.role}`} className="mb-2" />
      {groups.map((g) => (
        <ListGroup key={g.key} title={g.label ?? undefined} className={g.label ? undefined : 'mt-2'} testId={`more-group-${g.key.toLowerCase().replace(/[^a-z]+/g, '-')}`}>
          {/* The design system is in "You" below for everyone. */}
          {g.items.filter((item) => item.href !== DESIGN_SYSTEM_ITEM.href).map((item) => (
            <ListRow
              key={item.key}
              href={item.href}
              lead={lead(icon(item))}
              className={row}
              title={item.label}
              meta={descriptions.get(item.key)}
              end={item.count === 'inbox' && (inbox?.open ?? 0) > 0 ? <StatusBadge tone="warn" testId="more-inbox-count">{inbox!.open} open</StatusBadge> : undefined}
              testId={moreTestId(item)}
            />
          ))}
        </ListGroup>
      ))}
      <ListGroup title="You" testId="more-group-you">
        <ListRow href="/notifications" lead={lead(Bell, 'neutral')} className={row} title="Notifications" meta="What ProTech OS told you, and how it reaches you" testId="more-notifications" />
        <ListRow href="/account" lead={lead(UserCog, 'neutral')} className={row} title="Account" meta={user.email} testId="more-account" />
        <ListRow href={DESIGN_SYSTEM_ITEM.href} lead={lead(icon(DESIGN_SYSTEM_ITEM), 'neutral')} className={row} title="Design system" meta="The components every screen is built from" testId="more-design" />
        <ListRow onClick={signOut} lead={lead(LogOut, 'danger')} className={row} title="Sign out" chevron={false} testId="more-sign-out" />
      </ListGroup>
    </div>
  );
}
