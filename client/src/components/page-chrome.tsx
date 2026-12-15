// The shared page chrome every ProTech OS module uses (plan §5.11): one page title with its description and
// actions (PageHeader), and one row of underline section tabs (ModuleTabs), modelled on the Customers pages.
// The shell owns identity, theme, user and search; a module owns only its tabs and its content.
//
//  - ModuleTabs sits at the top of a module, right under the shell header, on desktop. On phones (D-50) it becomes
//    the floating bar at the bottom of the screen in place of the OS tabs. Rarely used pages (settings, audit logs,
//    admin) go in a menu at the end of the row (the bar's More) instead of being top-level tabs.
//  - PageHeader (components/ds/page-header.tsx, re-exported here) is the page's only title: no brand bars, welcome
//    heroes or eyebrows above it.
import { type ComponentType, type ReactNode, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type * as React from 'react';
import { Link, useLocation } from 'wouter';
import { ChevronDown, MoreHorizontal } from 'lucide-react';
import { useAppBarClaim, useAppBarContext } from '@/shell/app-bar';
import { BarItemBody, BarStrip, FIXED_TAB_WIDTH, barItemClass, barPlaces, labelCut } from '@/shell/PhoneNav';
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { cn } from '@/lib/utils';

// The one PageHeader lives with the design-system components (title, context line, headline numbers, primary action).
export { PageHeader, type PageHeaderProps, type HeadlineNumber, type PageAction } from '@/components/ds/page-header';

export interface ModuleTab {
  /** A command in More, such as a CSV download. It never changes the current page. */
  onSelect?: () => void;
  /** Optional compact text for the phone bar. The full label stays accessible. */
  phoneLabel?: string;
  href: string;
  label: string;
  icon?: ComponentType<{ className?: string }>;
  /** data-testid; defaults to `tab-<label>` */
  testId?: string;
  /** Active test: true/false, or 'exact' (only this path), or a prefix match by default. */
  active?: boolean | 'exact';
  /** Group heading inside the "More" menu. */
  group?: string;
  hidden?: boolean;
}

/**
 * A sideways-scrolling tab strip (phones, UI-032): fades the edge that has more tabs behind it, and keeps the
 * current tab scrolled into view. Nothing happens while every tab fits (desktop).
 */
export function useTabStrip(key?: unknown) {
  const ref = useRef<HTMLElement | null>(null);
  const [edges, setEdges] = useState({ left: false, right: false });
  // Bring the current tab into view when it changes, and again whenever the strip or its tabs change size
  // (tabs, fonts and actions that load later), until the person scrolls the strip themselves.
  const pending = useRef(true);
  const reveal = useRef(() => {});
  reveal.current = () => {
    const el = ref.current;
    if (!el || !pending.current || el.scrollWidth <= el.clientWidth + 2) return;
    if (!window.matchMedia('(max-width: 767px), (pointer: coarse)').matches) return; // desktop keeps its tabs as they are
    const current = el.querySelector<HTMLElement>('[aria-current="page"], [aria-selected="true"], [data-state="active"]');
    if (!current) return;
    const box = el.getBoundingClientRect();
    const r = current.getBoundingClientRect();
    if (r.left < box.left + 40 || r.right > box.right - 40) el.scrollLeft += r.left - box.left - (box.width - r.width) / 2;
  };
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const update = () => {
      const left = el.scrollLeft > 2;
      const right = el.scrollLeft + el.clientWidth < el.scrollWidth - 2;
      setEdges((e) => (e.left === left && e.right === right ? e : { left, right }));
    };
    const resized = () => { update(); reveal.current(); };
    const mine = () => { pending.current = false; };
    update();
    el.addEventListener('scroll', update, { passive: true });
    el.addEventListener('pointerdown', mine, { passive: true });
    el.addEventListener('wheel', mine, { passive: true });
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(resized);
    ro?.observe(el);
    for (const child of Array.from(el.children)) ro?.observe(child);
    const mo = typeof MutationObserver === 'undefined' ? null : new MutationObserver(() => {
      for (const child of Array.from(el.children)) ro?.observe(child);
      resized();
    });
    mo?.observe(el, { childList: true });
    return () => {
      el.removeEventListener('scroll', update);
      el.removeEventListener('pointerdown', mine);
      el.removeEventListener('wheel', mine);
      ro?.disconnect();
      mo?.disconnect();
    };
  }, []);
  useEffect(() => {
    pending.current = true;
    reveal.current();
  }, [key]);
  return {
    ref: (node: HTMLElement | null) => { ref.current = node; },
    attrs: { 'data-fade-left': edges.left || undefined, 'data-fade-right': edges.right || undefined } as Record<string, true | undefined>,
  };
}

/** A `<nav>` tab row that scrolls sideways with the edge fade and keeps `activeKey`'s tab in view (UI-032). */
export function TabStripNav({ activeKey, className, children, ...rest }: { activeKey?: unknown; className?: string; children: ReactNode } & Omit<React.ComponentProps<'nav'>, 'ref'>) {
  const strip = useTabStrip(activeKey);
  return (
    <nav ref={strip.ref} {...strip.attrs} {...rest} className={cn('tab-strip', className)}>
      {children}
    </nav>
  );
}

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

export function isTabActive(tab: ModuleTab, location: string) {
  if (tab.onSelect) return false;
  if (typeof tab.active === 'boolean') return tab.active;
  if (tab.active === 'exact' || tab.href === '/' || tab.href === '') return location === tab.href || (tab.href === '/' && location === '');
  return location === tab.href || location.startsWith(`${tab.href}/`);
}

const tabClass = (active: boolean) =>
  cn(
    // D-50: a compact underline row, 13px labels and 14px icons; the current tab is ink with a 2px brand underline.
    'relative flex h-10 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md px-2.5 text-[13px] font-medium outline-offset-[-3px] transition-colors',
    'after:pointer-events-none after:absolute after:inset-x-2 after:-bottom-px after:h-0.5 after:rounded-full',
    active ? 'text-foreground after:bg-primary' : 'text-muted-foreground hover:text-foreground after:bg-transparent',
  );

/** A link component other than wouter's (Proposals runs its own react-router inside the shell). */
export type TabLinkComponent = ComponentType<{
  href: string; className?: string; children?: ReactNode; 'aria-current'?: 'page'; 'data-testid'?: string;
  role?: string; 'aria-selected'?: boolean; 'aria-label'?: string;
}>;

/** How many places the phone bar has for an app's sections at most, the More item included (D-50; six since the
 * grid button left the bar, D-51). */
const BAR_SLOTS = 6;

/**
 * Section tabs. `more` items go in a menu at the end of the row (label `moreLabel`, or ⋯ when omitted); the menu
 * shows as active while one of its pages is open. `bleed` stretches the row edge to edge under the shell header (the
 * shell's main area has p-4 / sm:p-6). `end` sits at the right end (status chips, a page's actions).
 *
 * On phones (D-50) the first ModuleTabs on an app's page becomes the floating bar at the bottom of the screen: its
 * tabs replace the OS tabs there (shell/app-bar.tsx, shell/PhoneNav.tsx), same labels, links and test ids. The bar
 * shows up to six places: when there are more, the first five tabs stay and the rest join the `more` pages behind
 * the bar's More item. Only `end` stays at the top of the page. A second ModuleTabs on a page, and the tabs of an OS
 * page (Inbox), stay in the page as a row.
 */
export function ModuleTabs({
  tabs, more = [], moreLabel, moreAriaLabel, moreTestId = 'tab-more', fixedPhoneTabs = 0, label, end, bleed = false, className, location: locationOverride, linkComponent,
}: {
  tabs: ModuleTab[];
  more?: ModuleTab[];
  moreLabel?: string;
  /** Accessible name of the menu button (defaults to the label, or "More sections"). */
  moreAriaLabel?: string;
  moreTestId?: string;
  /** Pin the first N visible tabs on phones. Remaining sections stay under More. */
  fixedPhoneTabs?: number;
  label: string;
  end?: ReactNode;
  bleed?: boolean;
  className?: string;
  /** The current path, when the module has its own router; defaults to wouter's location. */
  location?: string;
  linkComponent?: TabLinkComponent;
}) {
  const [wouterLocation] = useLocation();
  const location = locationOverride ?? wouterLocation;
  const TabLink: TabLinkComponent = linkComponent ?? Link;
  const shown = tabs.filter((t) => !t.hidden);
  const extra = more.filter((t) => !t.hidden);
  const activeExtra = extra.find((t) => isTabActive(t, location));
  const nav = useTabStrip(location);
  const bar = useAppBarContext();
  const id = useId();
  const inBar = useAppBarClaim(id, label, !!bar && bar.phone && !!bar.slot && !bar.osPage);

  if (inBar && bar?.slot) {
    return (
      <>
        {end && (
          <div className={cn('flex min-h-11 min-w-0 items-center justify-end gap-2', bleed ? '-mx-4 -mt-4 mb-2 px-4' : className ? 'px-4 pt-1' : 'mb-2')} data-module-tabs="end">
            {end}
          </div>
        )}
        {createPortal(
          <AppBar
            tabs={shown} more={extra} moreAriaLabel={moreAriaLabel} moreTestId={moreTestId} label={label}
            location={location} TabLink={TabLink} fixed={fixedPhoneTabs}
          />,
          bar.slot,
        )}
      </>
    );
  }

  const groups = groupTabs(extra);
  return (
    <div
      className={cn(
        'flex min-w-0 items-center border-b border-border/70',
        bleed ? '-mx-4 -mt-4 mb-5 bg-background px-2 sm:-mx-6 sm:-mt-6 sm:px-4' : 'mb-5',
        className,
      )}
      data-module-tabs
    >
      <nav ref={nav.ref} {...nav.attrs} className="tab-strip no-scrollbar -mb-px flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto" aria-label={label}>
        {shown.map((t) => {
          const active = isTabActive(t, location);
          return (
            <TabLink key={t.href} href={t.href} className={cn('module-tab', tabClass(active))} aria-current={active ? 'page' : undefined} data-testid={t.testId ?? `tab-${slug(t.label)}`}>
              {t.icon && <t.icon className="size-3.5" />}
              {t.label}
            </TabLink>
          );
        })}
        {extra.length > 0 && (
          <DropdownMenu>
            <DropdownMenuTrigger
              className={tabClass(!!activeExtra)}
              aria-label={moreAriaLabel ?? moreLabel ?? 'More sections'}
              data-testid={moreTestId}
            >
              {moreLabel ? (
                <>
                  {moreLabel}
                  <ChevronDown className="size-3.5" />
                </>
              ) : (
                <MoreHorizontal className="size-4" />
              )}
            </DropdownMenuTrigger>
            <MoreMenuContent groups={groups} location={location} TabLink={TabLink} />
          </DropdownMenu>
        )}
      </nav>
      {end && <div className="flex shrink-0 items-center pl-3">{end}</div>}
    </div>
  );
}

type TabGroup = { group?: string; items: ModuleTab[] };

function groupTabs(items: ModuleTab[]): TabGroup[] {
  const groups: TabGroup[] = [];
  for (const t of items) {
    const last = groups[groups.length - 1];
    if (last && last.group === t.group) last.items.push(t);
    else groups.push({ group: t.group, items: [t] });
  }
  return groups;
}

function MoreMenuContent({ groups, location, TabLink, side, className }: { groups: TabGroup[]; location: string; TabLink: TabLinkComponent; side?: 'top' | 'bottom'; className?: string }) {
  return (
    <DropdownMenuContent align="end" side={side} sideOffset={side === 'top' ? 10 : undefined} className={cn('min-w-52', className)}>
      {groups.map((g, i) => (
        <div key={`${g.group ?? ''}-${i}`}>
          {i > 0 && <DropdownMenuSeparator />}
          {g.group && <DropdownMenuLabel className="text-xs font-medium text-muted-foreground">{g.group}</DropdownMenuLabel>}
          {g.items.map((t) => t.onSelect ? (
            <DropdownMenuItem key={t.testId ?? t.label} onSelect={t.onSelect} data-testid={t.testId}>
              {t.icon && <t.icon className="size-4" />}
              {t.label}
            </DropdownMenuItem>
          ) : (
            <DropdownMenuItem key={t.href} asChild className={cn(isTabActive(t, location) && 'bg-accent text-accent-foreground')}>
              <TabLink href={t.href} aria-current={isTabActive(t, location) ? 'page' : undefined} data-testid={t.testId ?? `tab-${slug(t.label)}`}>
                {t.icon && <t.icon className="size-4" />}
                {t.label}
              </TabLink>
            </DropdownMenuItem>
          ))}
        </div>
      ))}
    </DropdownMenuContent>
  );
}

/**
 * An app's sections in the phone bar (D-50): the app's tabs in the glass pill, the bar's full width (D-51: no grid
 * button in front; the side panel is the way to other apps), the current one under the lens, and More (the overflow
 * and the app's rarely used pages) at the end.
 * In the bar the overflow always reads "More" with the ellipsis, whatever the app calls its menu on desktop (Projects'
 * "Settings" holds Settings and the audit log; a "Settings" item there read like a second Settings).
 */
function AppBar({ tabs, more, moreAriaLabel, moreTestId, label, location, TabLink, fixed }: {
  fixed: number;
  tabs: ModuleTab[]; more: ModuleTab[]; moreAriaLabel?: string; moreTestId: string; label: string;
  location: string; TabLink: TabLinkComponent;
}) {
  const moreText = 'More';
  const withIcon = tabs.some((t) => t.icon);
  // As many sections as fit with their whole label (six places at most); the rest go behind More. Labels are never
  // cut short: the estimate from the measured labels is checked against the bar as drawn, and while a label is cut,
  // one place fewer. The check runs again whenever the bar or its text may have changed size: after every render,
  // when the bar or a label resizes, when fonts finish loading (iOS draws in SF, which can arrive after the first
  // layout), and on resize or rotation, which also start over from six places.
  const barLabel = (t: ModuleTab) => t.phoneLabel ?? t.label;
  const labels = tabs.map(barLabel);
  const key = `${labels.join('|')}|${more.length > 0}`;
  const [cap, setCap] = useState({ key, max: BAR_SLOTS });
  const max = cap.key === key ? cap.max : BAR_SLOTS;
  const places = fixed ? Math.min(fixed, tabs.length) : barPlaces(labels, moreText, more.length > 0, withIcon, max);
  const row = useRef<HTMLDivElement>(null);
  const check = useRef(() => {});
  check.current = () => {
    const els = [...(row.current?.querySelectorAll<HTMLElement>('[data-bar-label]') ?? [])];
    const shownPlaces = places + (places < tabs.length || more.length > 0 ? 1 : 0);
    // A label cut short, or the row wider than the room the bar has (the pill fits its row, up to the screen).
    const rowEl = row.current?.closest<HTMLElement>('[data-bar-row]');
    const over = !!rowEl && rowEl.scrollWidth > rowEl.clientWidth + 1;
    if (shownPlaces > 2 && (over || els.some(labelCut))) setCap({ key, max: shownPlaces - 1 });
  };
  useLayoutEffect(() => {
    if (fixed) return;
    check.current();
    const el = row.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => check.current());
    ro.observe(el);
    for (const label of el.querySelectorAll('[data-bar-label]')) ro.observe(label);
    return () => ro.disconnect();
  });
  useEffect(() => {
    if (fixed) return;
    let alive = true;
    const reset = () => { if (alive) setCap({ key, max: BAR_SLOTS }); };
    window.addEventListener('resize', reset);
    window.addEventListener('orientationchange', reset);
    const fonts = typeof document !== 'undefined' ? document.fonts : undefined;
    fonts?.ready.then(reset).catch(() => {});
    fonts?.addEventListener?.('loadingdone', reset);
    return () => {
      alive = false;
      window.removeEventListener('resize', reset);
      window.removeEventListener('orientationchange', reset);
      fonts?.removeEventListener?.('loadingdone', reset);
    };
  }, [key, fixed]);
  // Routing changes the selection only. Keep the same items under More even while one is active.
  const inPill = tabs.slice(0, places);
  const overflow = tabs.slice(places);
  const menu = [...(overflow.length ? [{ items: overflow }] : []), ...groupTabs(more)];
  const count = places + Number(menu.length > 0);
  const current = inPill.find((t) => isTabActive(t, location));
  const menuActive = !current && [...overflow, ...more].some((t) => isTabActive(t, location));
  const value = current ? current.href : menuActive ? '(more)' : null;
  return (
    // Drawn into the bar's one pill (PhoneNav.tsx BottomTabBar), which fits its width to these places.
    <div ref={row} className="flex h-12 min-w-0 items-center" data-app-bar={label}
      style={fixed ? { width: count * FIXED_TAB_WIDTH } : undefined}>
        <BarStrip value={value} label={label}
          index={menuActive ? places : inPill.findIndex((t) => t === current)}
          count={count}
          className={fixed ? 'w-full [&_[role=tab]]:min-w-0 [&_a[role=tab]]:px-px' : undefined}>
          {inPill.map((t) => {
            const on = t === current;
            return (
              <TabLink
                key={t.href}
                href={t.href}
                role="tab"
                aria-selected={on}
                aria-current={on ? 'page' : undefined}
                aria-label={t.label}
                className={barItemClass(on)}
                data-testid={t.testId ?? `tab-${slug(t.label)}`}
              >
                <BarItemBody on={on} icon={t.icon} label={barLabel(t)} />
              </TabLink>
            );
          })}
          {menu.length > 0 && (
            // The lens travels between options with role="tab"; the menu button inside stays a button.
            <div role="tab" aria-selected={menuActive} className="relative flex min-w-0">
              <DropdownMenu>
                <DropdownMenuTrigger
                  className={cn(barItemClass(menuActive), 'w-full')}
                  aria-label={moreAriaLabel ?? moreText}
                  data-testid={moreTestId}
                >
                  <BarItemBody on={menuActive} icon={withIcon ? MoreHorizontal : undefined} label={moreText} />
                </DropdownMenuTrigger>
                <MoreMenuContent groups={menu} location={location} TabLink={TabLink} side="top" className="phone-more min-w-56 max-w-[calc(100vw-2rem)] rounded-[20px] p-1.5 shadow-sheet [&_[role=menuitem]]:min-h-10!" />
              </DropdownMenu>
            </div>
          )}
        </BarStrip>
    </div>
  );
}
