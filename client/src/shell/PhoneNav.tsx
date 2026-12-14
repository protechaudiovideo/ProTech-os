// The phone bottom tab bar (D-45, docs/design-system/component-BottomTabBar.md; UI-041..UI-043): five places at the
// bottom of the screen below md (Today, Jobs, Packages or Inbox, Clock, More), chosen by the person's permissions
// (nav-model.ts phoneTabs). Icon 22px over a 12px label; the current tab is brand, the others ink-muted. A red count
// only for things that need action (open inbox items). Height 56px plus the iPhone home-bar strip; it never scrolls
// away. While it is mounted html[data-tab-bar] is set, which gives --shell-bottom-bar its height on phones (index.css)
// so the page content, the + button and modules' floating bars keep clear of it. Desktop keeps the sidebar.
import { useEffect } from 'react';
import { Link } from 'wouter';
import { useQuery } from '@tanstack/react-query';
import { cn } from '@/lib/utils';
import { isNavActive, type PhoneTab } from './nav-model';

/** The tab that shows as current: the one whose pages these are, else More (the rest of the app is under More). */
export function currentTab(tabs: ReadonlyArray<PhoneTab>, location: string): PhoneTab['key'] | null {
  const hit = tabs.find((t) => t.key !== 'more' && isNavActive(t, location));
  if (hit) return hit.key;
  return tabs.some((t) => t.key === 'more') ? 'more' : null;
}

export interface TabBarViewProps {
  tabs: ReadonlyArray<PhoneTab>;
  current: PhoneTab['key'] | null;
  /** Count dots by tab key. */
  counts?: Partial<Record<PhoneTab['key'], number>>;
  /** false: drawn in place (the /design showcase) instead of fixed to the bottom of the screen. */
  fixed?: boolean;
  className?: string;
}

/** The bar itself, without data: the shell's BottomTabBar and the /design page draw it. */
export function TabBarView({ tabs, current, counts = {}, fixed = true, className }: TabBarViewProps) {
  return (
    <nav
      aria-label="Main"
      data-testid={fixed ? 'bottom-tab-bar' : undefined}
      className={cn(
        'border-t border-line bg-surface/95 backdrop-blur supports-[backdrop-filter]:bg-surface/85',
        fixed && 'fixed inset-x-0 bottom-0 z-30 md:hidden',
        className,
      )}
      style={fixed ? { paddingBottom: 'env(safe-area-inset-bottom)', paddingLeft: 'env(safe-area-inset-left)', paddingRight: 'env(safe-area-inset-right)' } : undefined}
    >
      <ul className="grid h-14" style={{ gridTemplateColumns: `repeat(${tabs.length}, minmax(0, 1fr))` }}>
        {tabs.map((t) => {
          const on = current === t.key;
          const n = counts[t.key] ?? 0;
          return (
            <li key={t.key} className="flex">
              <Link
                href={t.href}
                aria-current={on ? 'page' : undefined}
                aria-label={n > 0 ? `${t.label}, ${n} need${n === 1 ? 's' : ''} action` : undefined}
                data-testid={`tabbar-${t.key}`}
                className={cn(
                  'flex min-h-11 flex-1 flex-col items-center justify-center gap-0.5 text-label outline-offset-[-4px]',
                  on ? 'text-brand' : 'text-ink-muted hover:text-ink',
                )}
              >
                <span className="relative">
                  <t.icon className="size-[22px]" aria-hidden />
                  {n > 0 && (
                    <span
                      className="absolute -top-1.5 left-[calc(100%-8px)] h-[18px] min-w-[18px] rounded-full bg-danger px-1 text-center text-[11px] font-semibold leading-[18px] text-on-danger"
                      data-testid={`tabbar-count-${t.key}`}
                    >
                      {n > 99 ? '99+' : n}
                    </span>
                  )}
                </span>
                <span className="leading-4">{t.label}</span>
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}

/** The shell's tab bar: phones only (md:hidden), with the open inbox count on the tab that leads to it. */
export function BottomTabBar({ tabs, location, inboxUser }: { tabs: ReadonlyArray<PhoneTab>; location: string; inboxUser: boolean }) {
  useEffect(() => {
    const el = document.documentElement;
    el.setAttribute('data-tab-bar', '');
    return () => el.removeAttribute('data-tab-bar');
  }, []);
  const { data } = useQuery<{ open: number }>({ queryKey: ['/api/inbox/count'], refetchInterval: 60_000, enabled: inboxUser });
  const open = inboxUser ? data?.open ?? 0 : 0;
  // The count goes on the Inbox tab, or on More when the inbox is one of More's rows.
  const counts = tabs.some((t) => t.key === 'inbox') ? { inbox: open } : { more: open };
  return <TabBarView tabs={tabs} current={currentTab(tabs, location)} counts={counts} />;
}
