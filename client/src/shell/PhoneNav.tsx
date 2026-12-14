// The phone bottom tab bar (D-45, docs/design-system/component-BottomTabBar.md; UI-041..UI-043): five places at the
// bottom of the screen below md (Today, Jobs, Packages or Inbox, Clock, More), chosen by the person's permissions
// (nav-model.ts phoneTabs). Icon 22px over a 12px label. A red count only for things that need action (open inbox
// items). A 60px pill floating 8px above the bottom edge (above the iPhone home bar); it never scrolls away. While it is mounted html[data-tab-bar] is set, which gives --shell-bottom-bar its height on phones (index.css)
// so the page content, the + button and modules' floating bars keep clear of it. Desktop keeps the sidebar.
//
// Liquid Glass (D-46): the bar is a floating pill of clear glass over the page, in the style of iOS 26, and the
// current tab is marked by the kit's lens, which travels to the new tab when another is chosen (GlassLens). The
// tabs are links with role="tab" (VoiceOver reads "Jobs, tab, 2 of 5", as on iOS) and aria-current. Text on the
// glass is ink (the current tab brand-ink on its brand-soft highlight), and the glass is tinted 72% in the surface
// colour, so labels keep 4.5:1 over whatever scrolls behind. The strip around the pill lets taps through to the page.
// Without WebGL2 the pill is a frosted CSS panel and the highlight simply moves.
import { useEffect } from 'react';
import { Link } from 'wouter';
import { useQuery } from '@tanstack/react-query';
import { cn } from '@/lib/utils';
import { GlassLens } from '@/components/liquid-glass/glass-lens';
import { GlassLayer, SURFACE_STYLE, useGlassHost } from '@/components/ui/glass';
import type { GlassOptics } from '@/components/liquid-glass/glass-layer';
import { isNavActive, type PhoneTab } from './nav-model';

/** The pill's glass: clear, lightly frosted, a 72% tint in the surface colour (see the header comment). */
export const TAB_BAR_TINT = 0.72;
const TAB_BAR_OPTICS: GlassOptics = {
  borderColor: '#000000',
  borderAlpha: 0.08,
  borderWidth: 0.5,
  saturation: 1.4,
  frostMix: 0.9,
  dark: { tint: 0.72, borderColor: '#ffffff', borderAlpha: 0.16 },
};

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
  const pill = useGlassHost<HTMLDivElement>(true);
  const strip = useGlassHost<HTMLDivElement>(true);
  return (
    <nav
      aria-label="Main"
      data-testid={fixed ? 'bottom-tab-bar' : undefined}
      // Sheets and menus that open over the bar picture the page under it, not the bar's own glass.
      data-glass-skip={fixed ? '' : undefined}
      className={cn(
        // The nav is the strip from the pill's top to the bottom edge; only the pill takes taps.
        'px-4',
        fixed && 'pointer-events-none fixed inset-x-0 bottom-0 z-30 md:hidden',
        className,
      )}
      style={fixed ? { paddingBottom: 'var(--tab-bar-gap, 8px)', paddingLeft: 'max(16px, env(safe-area-inset-left))', paddingRight: 'max(16px, env(safe-area-inset-right))' } : undefined}
    >
      <div
        ref={pill.ref}
        data-glass-host={pill.on ? '' : undefined}
        data-tab-bar-pill=""
        className="pointer-events-auto relative mx-auto max-w-md rounded-full border border-line bg-surface/85 p-1 shadow-sheet backdrop-blur-xl backdrop-saturate-150"
        style={pill.on ? SURFACE_STYLE : undefined}
      >
        {pill.on && <GlassLayer material="clear" tint={TAB_BAR_TINT} blur={8} swell={false} pull={false} optics={TAB_BAR_OPTICS} disabled={pill.covered} />}
        <div
          ref={strip.ref}
          role="tablist"
          aria-orientation="horizontal"
          data-glass-host={strip.on ? '' : undefined}
          className="relative isolate grid min-h-[52px] rounded-full"
          style={{ gridTemplateColumns: `repeat(${tabs.length}, minmax(0, 1fr))` }}
        >
          {strip.on && <GlassLens value={current} orientation="horizontal" disabled={strip.covered} />}
          {tabs.map((t) => {
            const on = current === t.key;
            const n = counts[t.key] ?? 0;
            return (
              <Link
                key={t.key}
                href={t.href}
                role="tab"
                aria-selected={on}
                aria-current={on ? 'page' : undefined}
                aria-label={n > 0 ? `${t.label}, ${n} need${n === 1 ? 's' : ''} action` : undefined}
                data-testid={`tabbar-${t.key}`}
                className={cn(
                  'relative flex min-h-11 flex-col items-center justify-center gap-0.5 rounded-full text-label outline-offset-[-4px]',
                  on ? 'text-brand-ink [[data-glass-traveling]_&]:text-ink' : 'text-ink',
                )}
              >
                {/* The current tab's flat highlight: the lens settles into it (its colour and its corners). */}
                {on && <span aria-hidden data-glass-highlight="" className="absolute inset-0 rounded-full bg-brand-soft [[data-glass-moving]_&]:opacity-0" />}
                <span className="relative z-20">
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
                <span className="relative z-20 leading-4">{t.label}</span>
              </Link>
            );
          })}
        </div>
      </div>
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
