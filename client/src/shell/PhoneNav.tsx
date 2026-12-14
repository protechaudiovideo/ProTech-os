// The phone's floating bar (D-45, D-46, D-50; docs/design-system/component-BottomTabBar.md; UI-041..UI-043): one
// liquid-glass pill at the bottom of the screen below md that changes with where you are.
//
//  - On OS pages (Today, Inbox, Apps, ...) it holds the OS tabs: Today, Projects, Packages or Inbox, Clock, Apps,
//    chosen by the person's permissions (nav-model.ts phoneTabs). A red count only for things that need action.
//  - Inside an app, the app's own section tabs take the pill's place (the shared ModuleTabs draws them into the
//    bar's slot, shell/app-bar.tsx), with a round grid button in front that goes to the Apps page (D-51), and the
//    app's rarely used pages behind a trailing More (always "More" with the ellipsis). The swap is a quick morph
//    (none with reduced motion).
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
import { useEffect, useRef, type ComponentType, type ReactNode } from 'react';
import { Link } from 'wouter';
import { useQuery } from '@tanstack/react-query';
import { LayoutGrid } from 'lucide-react';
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

/** A piece of the bar's clear glass: the tab pill, or the round grid button in front of an app's tabs. */
export function BarGlass({ children, className, testId }: { children: ReactNode; className?: string; testId?: string }) {
  const pill = useGlassHost<HTMLDivElement>(true);
  return (
    <div
      ref={pill.ref}
      data-glass-host={pill.on ? '' : undefined}
      data-tab-bar-pill=""
      data-testid={testId}
      className={cn('pointer-events-auto relative rounded-full border border-line bg-surface/85 shadow-sheet backdrop-blur-xl backdrop-saturate-150', className)}
      style={pill.on ? SURFACE_STYLE : undefined}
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
      className={cn('relative isolate flex min-h-12 rounded-full', className)}
    >
      {strip.on && <GlassLens value={value} orientation="horizontal" disabled={strip.covered} />}
      {children}
    </div>
  );
}

/** One tab's look: the flat highlight the lens settles into, a 20px icon over an 11px label (or a 12px label alone). */
export const barItemClass = (on: boolean, fit: 'equal' | 'label' = 'equal') =>
  cn(
    'relative flex min-h-12 min-w-0 flex-col items-center justify-center gap-0.5 rounded-full outline-offset-[-4px] select-none',
    // The OS tabs share the pill equally; an app's sections take their label's width and share what is left.
    fit === 'equal' ? 'flex-1 basis-0 px-1' : 'flex-auto px-2',
    on ? 'text-brand-ink [[data-glass-traveling]_&]:text-ink' : 'text-ink',
  );

export function BarItemBody({ on, icon: Icon, label, count, countTestId }: { on: boolean; icon?: ComponentType<{ className?: string }>; label: string; count?: number; countTestId?: string }) {
  const n = count ?? 0;
  return (
    <>
      {/* The current tab's flat highlight: the lens settles into it (its colour and its corners). */}
      {on && <span aria-hidden data-glass-highlight="" className="absolute inset-0 rounded-full bg-brand-soft [[data-glass-moving]_&]:opacity-0" />}
      {Icon && (
        <span className="relative z-20">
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
      <span data-bar-label="" className={cn('relative z-20 max-w-full truncate', Icon ? 'text-[11px] font-medium leading-[14px]' : 'text-xs font-semibold leading-4')}>{label}</span>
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
 * Room the labels need, in px (a 500 11px label, or a 600 12px one without icons), measured in the font a bar label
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
  if (!measure) return label.length * (withIcon ? 6.4 : 7);
  const drawn = document.querySelector('[data-shell-bar] [data-bar-label]');
  const cs = getComputedStyle(drawn ?? document.body);
  measure.font = `${withIcon ? 500 : 600} ${withIcon ? 11 : 12}px ${cs.fontFamily}`;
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
 * How many of an app's places fit the phone bar without cutting a label short (D-50): at most five, the More item
 * included when there is one; down to two (one section and More) when even three would cut a label.
 */
export function barPlaces(labels: string[], moreLabel: string, hasMore: boolean, withIcon: boolean, max = 5) {
  // The pill's inner width: the bar's column (16px sides, at most 448px), less Home (56px), the gap and the pill's edge.
  const width = typeof window === 'undefined' ? 320 : Math.min(window.innerWidth - 32, 448) - 56 - 8 - 8;
  const need = (l: string) => Math.max(44, labelWidth(l, withIcon) + 16);
  for (let k = Math.min(max, labels.length + (hasMore ? 1 : 0)); k >= 2; k--) {
    const all = !hasMore && k >= labels.length;
    const shown = all ? labels : [...labels.slice(0, k - 1), moreLabel];
    if (shown.reduce((sum, l) => sum + need(l), 0) <= width) return all ? labels.length : k - 1;
  }
  return Math.min(1, labels.length);
}

/** The OS tabs' pill. */
function OsPill({ tabs, current, counts = {}, className }: Omit<TabBarViewProps, 'fixed'>) {
  return (
    <BarGlass className={cn('w-full p-[3px]', className)}>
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
    </BarGlass>
  );
}

/** The fixed strip at the bottom of the screen that holds the bar; only what is inside it takes taps. */
function BarFrame({ children, fixed = true, className }: { children: ReactNode; fixed?: boolean; className?: string }) {
  return (
    <nav
      aria-label="Main"
      data-testid={fixed ? 'bottom-tab-bar' : undefined}
      data-shell-bar={fixed ? '' : undefined}
      // Sheets and menus that open over the bar picture the page under it, not the bar's own glass.
      data-glass-skip={fixed ? '' : undefined}
      className={cn('px-4', fixed && 'pointer-events-none fixed inset-x-0 bottom-0 z-30 md:hidden', className)}
      style={fixed ? { paddingBottom: 'var(--tab-bar-gap, 8px)', paddingLeft: 'max(16px, env(safe-area-inset-left))', paddingRight: 'max(16px, env(safe-area-inset-right))' } : undefined}
    >
      <div className="mx-auto flex max-w-md items-center gap-2">{children}</div>
    </nav>
  );
}

/** The OS bar without data: the /design page draws it in place. */
export function TabBarView({ fixed = true, className, ...rest }: TabBarViewProps) {
  return (
    <BarFrame fixed={fixed} className={className}>
      <OsPill {...rest} />
    </BarFrame>
  );
}

/** The round grid button in front of an app's tabs: to the Apps page, every app (D-51; the OS tabs come back). */
export function HomeButton() {
  return (
    <BarGlass className="size-14 shrink-0">
      <Link href="~/more" aria-label="Apps" data-testid="tabbar-home" className="flex size-full items-center justify-center rounded-full text-ink outline-offset-[-4px]">
        <LayoutGrid className="size-5" aria-hidden />
      </Link>
    </BarGlass>
  );
}

/**
 * The shell's bar: phones only (md:hidden). The OS tabs, with the open inbox count on the tab that leads to it,
 * unless an app holds the bar; then the slot shows that app's tabs (drawn by its ModuleTabs).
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
  // The OS tabs morph in when they come back from an app (not on the first load).
  const wasTaken = useRef(false);
  const morph = !taken && wasTaken.current;
  useEffect(() => { if (taken) wasTaken.current = true; }, [taken]);
  const { data } = useQuery<{ open: number }>({ queryKey: ['/api/inbox/count'], refetchInterval: 60_000, enabled: inboxUser });
  const open = inboxUser ? data?.open ?? 0 : 0;
  // The count goes on the Inbox tab, or on Apps when the inbox is one of the Apps page's rows.
  const counts = tabs.some((t) => t.key === 'inbox') ? { inbox: open } : { apps: open };
  return (
    <BarFrame>
      {!taken && <OsPill tabs={tabs} current={currentTab(tabs, location)} counts={counts} className={morph ? 'nav-morph' : undefined} />}
      <div ref={slotRef} data-app-bar-slot="" className="flex min-w-0 flex-1 items-center empty:hidden" />
    </BarFrame>
  );
}
