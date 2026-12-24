import { useSectionAnchor } from '@/shell/use-section-anchor';
// Section links stay in the module router. Portals put them in the global header
// on wide screens, or the title dropdown on compact screens.
import { PageSlots } from '@/shell/PageTools';
import { type ComponentType, type ReactNode, useEffect, useContext, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type * as React from 'react';
import { Link, useLocation } from 'wouter';
import { Check, ChevronDown, MoreHorizontal } from 'lucide-react';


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

/**
 * Section tabs. `more` items go in a menu at the end of the row (label `moreLabel`, or ⋯ when omitted); the menu
 * shows as active while one of its pages is open. `bleed` stretches the row edge to edge under the shell header (the
 * shell's main area has p-4 / sm:p-6). `end` sits at the right end (status chips, a page's actions).
 *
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
  const anchor = useSectionAnchor();
  const slots = useContext(PageSlots);
  if (slots) {
    const items = [...shown, ...extra];
    const current = items.find(t => isTabActive(t, location)) ?? shown[0];
    const count = Math.min(4, fixedPhoneTabs || 4);
    const direct = shown.slice(0, count).filter(t => !t.onSelect);
    const overflow = items.filter(t => !direct.includes(t));
    return <>
      {slots.sections && createPortal(
        <nav className="pilot-sections" aria-label={label}>
          {direct.map(t => (
            <TabLink key={t.href} href={t.href} aria-current={isTabActive(t, location) ? 'page' : undefined}
              data-testid={t.testId ?? 'tab-' + slug(t.label)}>{t.label}</TabLink>
          ))}
          {overflow.length > 0 && <DropdownMenu>
            <DropdownMenuTrigger className="pilot-trigger" aria-label={moreAriaLabel ?? moreLabel ?? 'More sections'} data-testid={moreTestId}>
              {moreLabel || 'More'} <ChevronDown size={14} aria-hidden />
            </DropdownMenuTrigger>
            <MoreMenuContent groups={groupTabs(overflow)} location={location} TabLink={TabLink} className="pilot-menu" />
          </DropdownMenu>}
        </nav>, slots.sections)}
      {slots.title && !slots.hasTitle && current && createPortal(<span>{current.label}</span>, slots.title)}
      {slots.picker && current && createPortal(<>
        {items.length > 1 && <DropdownMenu onOpenChange={anchor.onOpenChange}>
          <DropdownMenuTrigger ref={anchor.trigger} aria-label={label} className="pilot-trigger section-picker" data-testid="section-picker">
            <ChevronDown size={17} aria-hidden />
          </DropdownMenuTrigger>
          <MoreMenuContent placement={anchor.placement} groups={groupTabs(items)} location={location} TabLink={TabLink} className="pilot-menu" />
        </DropdownMenu>}
      </>, slots.picker)}
      {slots.tools && end && createPortal(<div className="page-actions" data-module-tabs="end">{end}</div>, slots.tools)}
    </>;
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
              title={moreAriaLabel ?? moreLabel ?? 'More sections'}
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

function MoreMenuContent({ groups, location, TabLink, side, className, placement }: { placement?: ReturnType<typeof useSectionAnchor>['placement']; groups: TabGroup[]; location: string; TabLink: TabLinkComponent; side?: 'top' | 'bottom'; className?: string }) {
  return (
    <DropdownMenuContent align="end" side={side} sideOffset={side === 'top' ? 10 : undefined} className={cn('min-w-52', className)} {...placement}>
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
                {isTabActive(t, location) && <Check aria-hidden className="ml-auto size-4" />}
              </TabLink>
            </DropdownMenuItem>
          ))}
        </div>
      ))}
    </DropdownMenuContent>
  );
}
