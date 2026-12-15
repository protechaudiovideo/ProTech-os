// The phone's floating bar (D-45, D-46, D-50; docs/design-system/component-BottomTabBar.md; UI-041..UI-043): one
// liquid-glass pill at the bottom of the screen below md that changes with where you are.
//
//  - On OS pages (Today, Inbox, Apps, ...) it holds the OS tabs: Today, Projects, Packages or Inbox, Clock,
//    chosen by the person's permissions (nav-model.ts phoneTabs). A red count only for things that need action.
//  - Inside an app, the app's own section tabs take the pill's place (the shared ModuleTabs draws them into the
//    bar's slot, shell/app-bar.tsx) in the same pill (no grid button in front any more, D-51: Ben
//    "remove the app button on each app and make the bottom bar have room for an extra button"), and the app's
//    rarely used pages behind a trailing More (always "More" with the ellipsis). The pill keeps the same gutters
//    as apps change. Their tabs fade out and in unless motion is reduced. Other apps are in the side panel,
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

const reducedMotion = () => typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

/** A still, non-interactive copy of the bar's places: no ids, roles, links or test ids, no lens canvas. */
function stillCopy(el: HTMLElement, prune?: (copy: HTMLElement) => void) {
  const copy = el.cloneNode(true) as HTMLElement;
  prune?.(copy);
  for (const node of [copy, ...copy.querySelectorAll<HTMLElement>('*')]) {
    for (const a of ['data-testid', 'id', 'role', 'aria-selected', 'aria-current', 'aria-label', 'aria-haspopup', 'aria-expanded', 'aria-controls', 'href', 'data-glass-host', 'data-app-bar', 'data-app-bar-slot', 'data-bar-row', 'data-bar-in', 'tabindex']) node.removeAttribute(a);
    // A Suspense boundary may have hidden the places already: the copy shows them as they were.
    if (node.style?.display === 'none') node.style.removeProperty('display');
  }
  copy.querySelectorAll('canvas, [data-glass-lens], style').forEach((c) => c.remove());
  copy.setAttribute('aria-hidden', 'true');
  copy.setAttribute('inert', '');
  return copy;
}

/**
 * The bar changes only when it changes hands (store.handovers: the OS tabs and an app, or two apps), never between
 * one app's sections (Ben, Dec 14: "it should change when switching between apps"). While the store holds the bar
 * for an app whose tabs are gone for a moment (its next page or section is loading), a still copy of its places
 * stays in the pill at the same width; it goes as soon as the app draws its tabs again (nothing moves), or turns into
 * the fading copy of the morph when the bar does change hands. Crossfade both rows together so the pill never goes
 * blank. A new handover interrupts the last one. Reduced motion skips the fades.
 */
function useBarMorph(store: AppBarStore) {
  const pill = useRef<HTMLDivElement | null>(null);
  const row = useRef<HTMLDivElement | null>(null);
  const slot = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    let seen = store.handovers;
    let pending = false;
    let still: HTMLElement | null = null;
    let before: HTMLElement | null = null;
    let disposed = false;
    let endFade: (() => void) | undefined;
    const unsubscribe = store.subscribe(() => {
      // Held: keep a still copy of the app's places where they were (taken now, while they are still drawn).
      if (store.holding() && !still && pill.current && slot.current?.firstElementChild) {
        still = stillCopy(slot.current.firstElementChild as HTMLElement);
        const box = document.createElement('div');
        box.className = 'shell-pill-row';
        box.setAttribute('data-bar-frozen', '');
        box.setAttribute('aria-hidden', 'true');
        box.setAttribute('inert', '');
        box.appendChild(still);
        still = box;
        pill.current.appendChild(box);
      }
      if (pending) return;
      pending = true;
      // What the bar shows before this change, for the fade out: the still copy, or the OS tabs (an app's new places
      // are already in the slot when it claims, so the slot is left out).
      if (!still && row.current) {
        before = stillCopy(row.current, (c) => c.querySelectorAll('[data-app-bar-slot] > *').forEach((n) => n.remove()));
      }
      // Decided once the commit is over: a page of the same app that releases and claims in one commit is no change.
      queueMicrotask(() => {
        if (disposed) return;
        pending = false;
        const changed = store.handovers !== seen;
        seen = store.handovers;
        let ghost: HTMLElement | null = before;
        before = null;
        if (still && !store.holding()) {
          if (changed) ghost = still;
          else still.remove();
          still = null;
        }
        const r = row.current;
        if (changed && endFade) {
          endFade();
          // Restart the incoming row only when a second handover interrupted it.
          if (r) void r.offsetWidth;
        }
        if (!changed || reducedMotion() || !pill.current || !r || !ghost?.childElementCount || !ghost.textContent) {
          ghost?.remove();
          return;
        }
        const outgoing = ghost;
        outgoing.removeAttribute('data-bar-frozen');
        outgoing.setAttribute('data-bar-ghost', '');
        if (!outgoing.isConnected) pill.current.appendChild(outgoing);
        r.setAttribute('data-bar-in', '');
        // Scope cleanup to this handover, including when a quick navigation
        // cancels it before the browser dispatches animationend.
        const complete = (event?: AnimationEvent) => {
          if (event && (event.target !== outgoing || event.animationName !== 'bar-out')) return;
          clearTimeout(timer);
          outgoing.removeEventListener('animationend', complete);
          outgoing.remove();
          r.removeAttribute('data-bar-in');
          endFade = undefined;
        };
        const timer = window.setTimeout(complete, iosMotion.results.enter + 80);
        endFade = complete;
        outgoing.addEventListener('animationend', complete);
      });
    });
    return () => { disposed = true; unsubscribe(); endFade?.(); still?.remove(); };
  }, [store]);
  return { pill, row, slot };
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
  const morph = useBarMorph(store);
  return (
    <BarFrame>
      <BarGlass glassRef={morph.pill} className="shell-pill">
        <div ref={morph.row} data-bar-row="" className="shell-pill-row">
          {!taken && <OsStrip tabs={tabs} current={currentTab(tabs, location)} counts={counts} />}
          <div ref={(el) => { morph.slot.current = el; slotRef(el); }} data-app-bar-slot="" className="contents" />
        </div>
      </BarGlass>
    </BarFrame>
  );
}
