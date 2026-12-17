// The phone's floating bar (D-45, D-46, D-50; docs/design-system/component-BottomTabBar.md; UI-041..UI-043): one
// liquid-glass pill at the bottom of the screen below md that changes with where you are.
//
//  - On OS pages (Today, Inbox, Apps, ...) it holds the OS tabs: Today, Projects, Track or Inbox, Clock,
//    chosen by the person's permissions (nav-model.ts phoneTabs). A red count only for things that need action.
//  - Inside an app, the app's own section tabs take the pill's place (the shared ModuleTabs draws them into the
//    bar's slot, shell/app-bar.tsx) in the same pill (no grid button in front any more, D-51: Ben
//    "remove the app button on each app and make the bottom bar have room for an extra button"), and the app's
//    rarely used pages behind a trailing More (always "More" with the ellipsis). The pill keeps the same gutters
//    as apps change. The pill slides down and back up when changing apps. Other apps are in the side panel,
//    opened by a left-edge swipe or the header menu button (AppsPanel.tsx).
//  - Anything that covers the screen (a dialog, a sheet, the photo viewer, the side panel: marked data-covers-bar)
//    hides the bar, an app's accessory and the + button until it closes (index.css).
//
// Icons 20px over an 11px label; the pill is 56px tall, floating 8px above the bottom edge (above the iPhone home
// bar); it never scrolls away. While it is mounted html[data-tab-bar] is set, which gives --shell-bottom-bar its
// height on phones (index.css) so the page content, the + button and modules' floating accessories keep clear of
// it. Desktop keeps the sidebar.
//
// Liquid Glass (D-46): the pill is clear glass over the page, in the style of iOS 26, and the current tab is marked by
// the kit's lens, which travels to the new tab when another is chosen (GlassLens). The tabs are links with role="tab"
// (VoiceOver reads "Jobs, tab, 2 of 5", as on iOS) and aria-current. Text on the glass is ink (the current tab
// brand-ink on its brand-soft highlight), and the glass is tinted 72% in the surface colour, so labels keep 4.5:1
// over whatever scrolls behind. The strip around the pill lets taps through to the page. Without WebGL2 the pill is
// a frosted CSS panel and the highlight simply moves.
import { useEffect, useLayoutEffect, useRef, type ComponentType, type ReactNode, type Ref } from 'react';
import { createPortal } from 'react-dom';
import { Link } from 'wouter';
import { useQuery } from '@tanstack/react-query';
import { cn } from '@/lib/utils';
import { iosMotion } from '@/components/ds/motion';
import { SlidingHighlight } from '@/components/ui/sliding-highlight';
import { GlassLens } from '@/components/liquid-glass/glass-lens';
import { GlassLayer, SURFACE_STYLE, useGlassHost } from '@/components/ui/glass';
import type { GlassOptics } from '@/components/liquid-glass/glass-layer';
import { isNavActive, type PhoneTab } from './nav-model';
import { stillCopy } from './BarMotion';
import { useAppBarTaken, type AppBarStore } from './app-bar';

/** The pill's glass: clear, lightly frosted, a 72% tint in the surface colour (see the header comment). */
export const TAB_BAR_TINT = 0.72;
const TAB_BAR_OPTICS: GlassOptics = {
  borderColor: '#000000',
  borderAlpha: 0.08,
  borderWidth: 0.5,
  saturation: 1.55,
  frostMix: 0.68,
  dark: { tint: 0.72, borderColor: '#ffffff', borderAlpha: 0.16 },
};

/** Pages reached through the side panel can have no matching OS tab. */
export function currentTab(tabs: ReadonlyArray<PhoneTab>, location: string): PhoneTab['key'] | null {
  return tabs.find((t) => isNavActive(t, location))?.key ?? null;
}

/** The bar's clear glass: one pill, 56px tall (3px padding, 1px border, 48px items) wherever it is drawn. */
export function BarGlass({ children, className, testId, glassRef }: {
  children: ReactNode; className?: string; testId?: string; glassRef?: Ref<HTMLDivElement>;
}) {
  const pill = useGlassHost<HTMLDivElement>(true, glassRef);
  // Route and filter changes can replace everything under the fixed glass without a scroll
  // or resize. Refresh the kit's cached backdrop once the new content has settled.
  useEffect(() => {
    const host = pill.node;
    if (!host || !pill.on || pill.covered || !host.closest('[data-shell-bar]')) return;
    const main = document.querySelector('[data-shell-main]');
    if (!main) return;
    let timer: number;
    const refresh = () => {
      clearTimeout(timer);
      timer = window.setTimeout(() => host.dispatchEvent(new Event('glass-measure')), iosMotion.results.enter);
    };
    const observer = new MutationObserver(refresh);
    observer.observe(main, { childList: true, subtree: true, characterData: true });
    refresh();
    return () => { observer.disconnect(); clearTimeout(timer); };
  }, [pill.node, pill.on, pill.covered]);
  return (
    <div
      ref={pill.ref}
      data-glass-host={pill.on ? '' : undefined}
      data-tab-bar-pill=""
      data-testid={testId}
      className={cn('pointer-events-auto relative box-border h-14 shrink-0 rounded-full border border-line bg-surface/75 p-[3px] shadow-sheet backdrop-blur-lg backdrop-saturate-150', className)}
      style={pill.on ? SURFACE_STYLE : undefined}
    >
      {pill.on && <GlassLayer material="clear" tint={TAB_BAR_TINT} blur={6} swell={false} pull={false} optics={TAB_BAR_OPTICS} disabled={pill.covered} />}
      {children}
    </div>
  );
}

/**
 * The row of tabs inside the pill, with the lens that marks the current one. Options carry role="tab". Every place
 * in a bar gets an equal share of the space inside the pill, including More.
 */
export function BarStrip({ value, index, count, label, children, className }: { index: number; count: number; value: string | null; label?: string; children: ReactNode; className?: string }) {
  const strip = useGlassHost<HTMLDivElement>(true);
  return (
    <div
      ref={strip.ref}
      role="tablist"
      aria-label={label}
      aria-orientation="horizontal"
      data-glass-host={strip.on ? '' : undefined}
      data-bar-strip=""
      className={cn('relative isolate h-12 w-full min-w-0 rounded-full', className)}
    >
      {strip.on
        ? <GlassLens value={value} orientation="horizontal" disabled={strip.covered} />
        : <SlidingHighlight index={index} count={count} />}
      {children}
    </div>
  );
}

export const barItemClass = (on: boolean) =>
  cn(
    'relative box-border flex h-12 min-w-0 flex-col items-center justify-center gap-0.5 rounded-full px-px outline-offset-[-4px] select-none md:min-w-16 md:px-1.5',
    on ? 'text-brand-ink [[data-glass-traveling]_&]:text-ink' : 'text-ink',
  );

export function BarItemBody({ on, icon: Icon, label, count, countTestId }: { on: boolean; icon?: ComponentType<{ className?: string }>; label: string; count?: number; countTestId?: string }) {
  const n = count ?? 0;
  return (
    <>
      {/* The current tab's flat highlight: the lens settles into it (its colour and its corners). */}
      {on && <span aria-hidden data-glass-highlight="" className="absolute inset-0 rounded-full bg-brand-soft [[data-glass-moving]_&]:opacity-0" />}
      {Icon && (
        <span className="relative z-20 block size-5" data-bar-icon="">
          <Icon className="size-5" aria-hidden />
          {n > 0 && (
            <span
              className="absolute -top-1.5 left-[calc(100%-8px)] h-[18px] min-w-[18px] rounded-full bg-danger px-1 text-center text-[11px] font-semibold leading-[18px] text-on-danger"
              data-testid={countTestId}
            >
              {n > 99 ? '99+' : n}
            </span>
          )}
        </span>
      )}
      <span data-bar-label="" className={cn('relative z-20 block h-3.5 max-w-full truncate whitespace-nowrap text-[11px] leading-[14px]', Icon ? 'font-medium' : 'font-semibold')}>{label}</span>
    </>
  );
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

/** The OS tabs (inside the bar's one pill). */
function OsStrip({ tabs, current, counts = {} }: Omit<TabBarViewProps, 'fixed' | 'className'>) {
  return (
    <BarStrip value={current} index={tabs.findIndex((t) => t.key === current)} count={tabs.length}>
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
            className={barItemClass(on)}
          >
            <BarItemBody on={on} icon={t.icon} label={t.label} count={n} countTestId={`tabbar-count-${t.key}`} />
          </Link>
        );
      })}
    </BarStrip>
  );
}

/**
 * The fixed strip at the bottom of the screen that holds the bar; only what is inside it takes taps.
 * One geometry on every page (Ben, Dec 14: "make it stay in the exact same vertical space"): the strip is drawn
 * straight into <body> (so no page's transform, filter or scroller can become its containing block), is exactly
 * --shell-bottom-bar tall (56px + the gap) and sits on the bottom edge; nothing a page or an app draws changes it.
 */
function BarFrame({ children, fixed = true, className }: { children: ReactNode; fixed?: boolean; className?: string }) {
  const nav = (
    <nav
      aria-label="Main"
      data-testid={fixed ? 'bottom-tab-bar' : undefined}
      data-shell-bar={fixed ? '' : undefined}
      // Sheets and menus that open over the bar picture the page under it, not the bar's own glass.
      data-glass-skip={fixed ? '' : undefined}
      className={cn(fixed ? 'shell-bar md:hidden' : 'px-4', className)}
    >
      <div className="mx-auto flex h-14 w-full max-w-md items-center justify-center">{children}</div>
    </nav>
  );
  return fixed && typeof document !== 'undefined' ? createPortal(nav, document.body) : nav;
}

/** The OS bar without data: the /design page draws it in place. */
export function TabBarView({ fixed = true, className, tabs, current, counts }: TabBarViewProps) {
  return (
    <BarFrame fixed={fixed} className={className}>
      <BarGlass className="max-md:w-full">
        <OsStrip tabs={tabs} current={current} counts={counts} />
      </BarGlass>
    </BarFrame>
  );
}

// Keep a still row across lazy remounts within an app. BarSwitch handles the
// actual change of app, including routes that replace this entire portal.
function useHeldBar(store: AppBarStore) {
  const pill = useRef<HTMLDivElement | null>(null);
  const slot = useRef<HTMLDivElement | null>(null);
  useLayoutEffect(() => {
    let still: HTMLElement | null = null;
    const unsubscribe = store.subscribe(() => {
      if (!store.holding()) {
        still?.remove();
        still = null;
      } else if (!still && pill.current && slot.current?.firstElementChild) {
        still = document.createElement('div');
        still.className = 'shell-pill-row';
        still.setAttribute('data-bar-frozen', '');
        still.setAttribute('aria-hidden', 'true');
        still.setAttribute('inert', '');
        still.appendChild(stillCopy(slot.current.firstElementChild as HTMLElement));
        pill.current.appendChild(still);
      }
    });
    return () => { unsubscribe(); still?.remove(); };
  }, [store]);
  return { pill, slot };
}

/**
 * The shell's bar: phones only (md:hidden). The OS tabs, with the open inbox count on the tab that leads to it,
 * unless an app holds the bar; then the slot shows that app's tabs (drawn by its ModuleTabs). Both use the same pill.
 */
export function BottomTabBar({ tabs, location, inboxUser, store, slotRef }: {
  tabs: ReadonlyArray<PhoneTab>; location: string; inboxUser: boolean; store: AppBarStore; slotRef: (el: HTMLDivElement | null) => void;
}) {
  useLayoutEffect(() => {
    const el = document.documentElement;
    el.setAttribute('data-tab-bar', '');
    return () => el.removeAttribute('data-tab-bar');
  }, []);
  const taken = useAppBarTaken(store);
  const { data } = useQuery<{ open: number }>({ queryKey: ['/api/inbox/count'], refetchInterval: 60_000, enabled: inboxUser && tabs.some(t => t.key === 'inbox') });
  const counts = { inbox: inboxUser ? data?.open ?? 0 : 0 };
  const held = useHeldBar(store);
  return (
    <BarFrame>
      <BarGlass glassRef={held.pill} className="shell-pill">
        <div data-bar-row="" className="shell-pill-row">
          {!taken && <OsStrip tabs={tabs} current={currentTab(tabs, location)} counts={counts} />}
          <div ref={(el) => { held.slot.current = el; slotRef(el); }} data-app-bar-slot="" className="contents" />
        </div>
      </BarGlass>
    </BarFrame>
  );
}
