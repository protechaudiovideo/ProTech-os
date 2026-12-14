// The phone's floating bar (D-45, D-46, D-50; docs/design-system/component-BottomTabBar.md; UI-041..UI-043): one
// liquid-glass pill at the bottom of the screen below md that changes with where you are.
//
//  - On OS pages (Today, Inbox, Apps, ...) it holds the OS tabs: Today, Projects, Packages or Inbox, Clock, Apps,
//    chosen by the person's permissions (nav-model.ts phoneTabs). A red count only for things that need action.
//  - Inside an app, the app's own section tabs take the pill's place (the shared ModuleTabs draws them into the
//    bar's slot, shell/app-bar.tsx) in the same pill (no grid button in front any more, D-51: Ben
//    "remove the app button on each app and make the bottom bar have room for an extra button"), and the app's
//    rarely used pages behind a trailing More (always "More" with the ellipsis). The pill fits its places and its
//    width travels when they change, the places fading out and in (useBarMorph; none with reduced motion). From inside an app the other apps are the side panel's: the left-edge swipe or the header's
//    menu button (AppsPanel.tsx).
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
import { useEffect, useLayoutEffect, useRef, useState, type ComponentType, type CSSProperties, type ReactNode, type Ref } from 'react';
import { createPortal } from 'react-dom';
import { Link } from 'wouter';
import { useQuery } from '@tanstack/react-query';
import { cn } from '@/lib/utils';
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
  saturation: 1.4,
  frostMix: 0.9,
  dark: { tint: 0.72, borderColor: '#ffffff', borderAlpha: 0.16 },
};

/** The tab that shows as current: the one whose pages these are, else Apps (the rest of the OS is on Apps). */
export function currentTab(tabs: ReadonlyArray<PhoneTab>, location: string): PhoneTab['key'] | null {
  const hit = tabs.find((t) => t.key !== 'apps' && isNavActive(t, location));
  if (hit) return hit.key;
  return tabs.some((t) => t.key === 'apps') ? 'apps' : null;
}

/** The bar's clear glass: one pill, 56px tall (3px padding, 1px border, 48px items) wherever it is drawn. */
export function BarGlass({ children, className, testId, style, glassRef }: {
  children: ReactNode; className?: string; testId?: string; style?: CSSProperties; glassRef?: Ref<HTMLDivElement>;
}) {
  const pill = useGlassHost<HTMLDivElement>(true, glassRef);
  return (
    <div
      ref={pill.ref}
      data-glass-host={pill.on ? '' : undefined}
      data-tab-bar-pill=""
      data-testid={testId}
      className={cn('pointer-events-auto relative box-border h-14 shrink-0 rounded-full border border-line bg-surface/85 p-[3px] shadow-sheet backdrop-blur-xl backdrop-saturate-150', className)}
      style={pill.on ? { ...SURFACE_STYLE, ...style } : style}
    >
      {pill.on && <GlassLayer material="clear" tint={TAB_BAR_TINT} blur={8} swell={false} pull={false} optics={TAB_BAR_OPTICS} disabled={pill.covered} />}
      {children}
    </div>
  );
}

/** The row of tabs inside the pill, with the lens that marks the current one. Options carry role="tab". */
export function BarStrip({ value, label, children, className }: { value: string | null; label?: string; children: ReactNode; className?: string }) {
  const strip = useGlassHost<HTMLDivElement>(true);
  return (
    <div
      ref={strip.ref}
      role="tablist"
      aria-label={label}
      aria-orientation="horizontal"
      data-glass-host={strip.on ? '' : undefined}
      className={cn('relative isolate flex h-12 min-w-0 rounded-full', className)}
    >
      {strip.on && <GlassLens value={value} orientation="horizontal" disabled={strip.covered} />}
      {children}
    </div>
  );
}

/**
 * One tab's look: the flat highlight the lens settles into, a 20px icon over an 11px label (an 11px label alone
 * when the app's sections have no icons). Every item is exactly 48px tall, in the OS bar and in every app's.
 */
export const barItemClass = (on: boolean, fit: 'equal' | 'label' = 'equal') =>
  cn(
    'relative box-border flex h-12 flex-col items-center justify-center gap-0.5 rounded-full outline-offset-[-4px] select-none',
    // The OS tabs are equal (64px, wider only for a long label); an app's sections take their label's width (and
    // would only give way, cutting a label the bar then notices, if the row ever outgrew the screen).
    fit === 'equal' ? 'min-w-16 shrink-0 px-1.5' : 'min-w-14 shrink px-2.5',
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

/**
 * Room the labels need, in px (a 500 11px label, or a 600 11px one without icons), measured in the font a bar label
 * is drawn in. This is only the first guess: canvas may not know the system font (Safari and -apple-system), so the
 * bar also checks the labels as drawn (labelCut) and gives up a place while one is cut short.
 */
let measure: CanvasRenderingContext2D | null | undefined;
export function labelWidth(label: string, withIcon: boolean) {
  if (measure === undefined) {
    try {
      measure = document.createElement('canvas').getContext('2d');
    } catch {
      measure = null;
    }
  }
  if (!measure) return label.length * (withIcon ? 6.4 : 6.7);
  const drawn = document.querySelector('[data-shell-bar] [data-bar-label]');
  const cs = getComputedStyle(drawn ?? document.body);
  measure.font = `${withIcon ? 500 : 600} 11px ${cs.fontFamily}`;
  const spacing = Number.parseFloat(cs.letterSpacing);
  // A little extra: SF is wider than most fallbacks.
  return measure.measureText(label).width * 1.04 + (drawn && Number.isFinite(spacing) ? spacing * label.length : 0);
}

/**
 * Whether a bar label is cut short as drawn. Not from scrollWidth alone (WebKit can report no overflow on an
 * ellipsised line): the label's text is also measured whole, in its own computed font, by a hidden copy inside it.
 */
export function labelCut(el: HTMLElement) {
  if (el.scrollWidth > el.clientWidth + 1) return true;
  const probe = document.createElement('span');
  probe.textContent = el.textContent;
  probe.setAttribute('aria-hidden', 'true');
  probe.style.cssText = 'position:absolute;left:0;top:0;visibility:hidden;pointer-events:none;white-space:nowrap;width:auto;max-width:none;overflow:visible;padding:0;margin:0;border:0';
  el.appendChild(probe);
  // Both in screen pixels, so the bar's morph (a scale) does not matter.
  const whole = probe.getBoundingClientRect().width;
  const box = el.getBoundingClientRect().width;
  probe.remove();
  return whole > box + 0.5;
}

/**
 * How many of an app's places fit the phone bar without cutting a label short (D-50, D-51): at most six, the More
 * item included when there is one; down to two (one section and More) when even three would cut a label.
 */
export function barPlaces(labels: string[], moreLabel: string, hasMore: boolean, withIcon: boolean, max = 6) {
  // The pill's inner width: the bar's column (16px sides, at most 448px), less the pill's edge (3px padding, 1px border).
  const width = typeof window === 'undefined' ? 320 : Math.min(window.innerWidth - 32, 448) - 8;
  const need = (l: string) => Math.max(56, labelWidth(l, withIcon) + 20);
  for (let k = Math.min(max, labels.length + (hasMore ? 1 : 0)); k >= 2; k--) {
    const all = !hasMore && k >= labels.length;
    const shown = all ? labels : [...labels.slice(0, k - 1), moreLabel];
    if (shown.reduce((sum, l) => sum + need(l), 0) <= width) return all ? labels.length : k - 1;
  }
  return Math.min(1, labels.length);
}

/** The OS tabs (inside the bar's one pill). */
function OsStrip({ tabs, current, counts = {} }: Omit<TabBarViewProps, 'fixed' | 'className'>) {
  return (
    <BarStrip value={current}>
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
      <BarGlass>
        <OsStrip tabs={tabs} current={current} counts={counts} />
      </BarGlass>
    </BarFrame>
  );
}

const reducedMotion = () => typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

/**
 * The pill's width follows what it holds (Ben, Dec 14: "a really nice expand and contract animation to
 * increase/decrease the width of the nav bar depending on how much space it needs"). The places sit in a row of
 * their own width (never squeezed: labels keep their size), centred in the pill; the pill's width is that row's
 * measured width and moves to a new one with a spring-like ease (index.css .shell-pill), clipping the row at its
 * edges meanwhile, so nothing is scaled or squashed. When the bar changes hands (the OS tabs and an app, or two
 * apps; not between one app's sections) the old places fade out from a copy of them and the new ones fade in, one
 * after the other. Reduced motion: no width animation and no fades.
 */
function useBarMorph(store: AppBarStore) {
  const pill = useRef<HTMLDivElement | null>(null);
  const row = useRef<HTMLDivElement | null>(null);
  const [width, setWidth] = useState<number | null>(null);
  // The width: the row's own, measured as laid out (its places at their natural size), plus the pill's edge.
  useLayoutEffect(() => {
    const el = row.current;
    if (!el) return;
    const measure = () => setWidth(Math.ceil(el.getBoundingClientRect().width) + 8);
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  // Who holds the bar ("os" or the app's label). A change is decided once the commit is over: a page of the same
  // app that releases and claims in one commit is no change.
  useEffect(() => {
    let before: string | null = null;
    let snapshot: HTMLElement | null = null;
    const holder = () => store.ownerLabel() ?? 'os';
    let shown = holder();
    const timers: number[] = [];
    const unsubscribe = store.subscribe(() => {
      if (before !== null) return;
      before = shown;
      // A copy of the places as they are now, before the new ones are drawn.
      snapshot = row.current && row.current.childElementCount ? (row.current.cloneNode(true) as HTMLElement) : null;
      queueMicrotask(() => {
        const now = holder();
        const changed = now !== before;
        before = null;
        shown = now;
        const ghost = snapshot;
        snapshot = null;
        if (!changed || reducedMotion() || !pill.current || !row.current) return;
        if (ghost) {
          for (const el of [ghost, ...ghost.querySelectorAll('*')]) {
            for (const a of ['data-testid', 'id', 'role', 'aria-selected', 'aria-current', 'aria-label', 'href', 'data-glass-host']) el.removeAttribute(a);
          }
          ghost.querySelectorAll('canvas, [data-glass-lens]').forEach((c) => c.remove());
          ghost.setAttribute('aria-hidden', 'true');
          ghost.setAttribute('inert', '');
          ghost.setAttribute('data-bar-ghost', '');
          ghost.removeAttribute('data-bar-row');
          pill.current.appendChild(ghost);
          timers.push(window.setTimeout(() => ghost.remove(), 260));
        }
        const r = row.current;
        r.removeAttribute('data-bar-in');
        void r.offsetWidth; // restart the fade-in
        r.setAttribute('data-bar-in', '');
        timers.push(window.setTimeout(() => r.removeAttribute('data-bar-in'), 700));
      });
    });
    return () => { unsubscribe(); timers.forEach(clearTimeout); };
  }, [store]);
  return { pill, row, width };
}

/**
 * The shell's bar: phones only (md:hidden). The OS tabs, with the open inbox count on the tab that leads to it,
 * unless an app holds the bar; then the slot shows that app's tabs (drawn by its ModuleTabs). One pill for both, so
 * its width can travel between them.
 */
export function BottomTabBar({ tabs, location, inboxUser, store, slotRef }: {
  tabs: ReadonlyArray<PhoneTab>; location: string; inboxUser: boolean; store: AppBarStore; slotRef: (el: HTMLDivElement | null) => void;
}) {
  useEffect(() => {
    const el = document.documentElement;
    el.setAttribute('data-tab-bar', '');
    return () => el.removeAttribute('data-tab-bar');
  }, []);
  const taken = useAppBarTaken(store);
  const { data } = useQuery<{ open: number }>({ queryKey: ['/api/inbox/count'], refetchInterval: 60_000, enabled: inboxUser });
  const open = inboxUser ? data?.open ?? 0 : 0;
  // The count goes on the Inbox tab, or on Apps when the inbox is one of the Apps page's rows.
  const counts = tabs.some((t) => t.key === 'inbox') ? { inbox: open } : { apps: open };
  const morph = useBarMorph(store);
  return (
    <BarFrame>
      <BarGlass
        glassRef={morph.pill}
        className="shell-pill"
        style={{ width: morph.width ?? undefined }}
      >
        <div ref={morph.row} data-bar-row="" className="shell-pill-row">
          {!taken && <OsStrip tabs={tabs} current={currentTab(tabs, location)} counts={counts} />}
          <div ref={slotRef} data-app-bar-slot="" className="contents" />
        </div>
      </BarGlass>
    </BarFrame>
  );
}
