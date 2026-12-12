// The shared page chrome every ProTech OS module uses (plan §5.11): one page title with its description and
// actions (PageHeader), and one row of underline section tabs (ModuleTabs), modelled on the Customers pages.
// The shell owns identity, theme, user and search; a module owns only its tabs and its content.
//
//  - ModuleTabs sits at the top of a module, right under the shell header. On phones the row scrolls sideways
//    inside its own strip (never the page). Rarely used pages (settings, audit logs, admin) go in a menu at the
//    end of the row instead of being top-level tabs.
//  - PageHeader is the page's only title: no brand bars, welcome heroes or eyebrows above it.
import type { ComponentType, ReactNode } from 'react';
import { Link, useLocation } from 'wouter';
import { ChevronDown, MoreHorizontal } from 'lucide-react';
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { cn } from '@/lib/utils';

export function PageHeader({
  title, description, actions, className, testId = 'text-page-title',
}: {
  title: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  className?: string;
  /** data-testid of the title; pages that had their own title test id keep it. */
  testId?: string;
}) {
  return (
    <div className={cn('mb-6 flex flex-wrap items-end justify-between gap-3', className)} data-page-header>
      <div className="min-w-0">
        <h1 className="font-heading text-2xl font-semibold tracking-tight" data-testid={testId}>{title}</h1>
        {description && <p className="mt-1 text-sm text-muted-foreground">{description}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

export interface ModuleTab {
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

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

export function isTabActive(tab: ModuleTab, location: string) {
  if (typeof tab.active === 'boolean') return tab.active;
  if (tab.active === 'exact' || tab.href === '/' || tab.href === '') return location === tab.href || (tab.href === '/' && location === '');
  return location === tab.href || location.startsWith(`${tab.href}/`);
}

const tabClass = (active: boolean) =>
  cn(
    'flex shrink-0 items-center gap-2 whitespace-nowrap border-b-2 px-3 py-2.5 text-sm font-medium outline-offset-[-3px]',
    active ? 'border-primary text-foreground' : 'border-transparent text-muted-foreground hover:text-foreground',
  );

/**
 * Underline section tabs. `more` items go in a menu at the end of the row (label `moreLabel`, or ⋯ when
 * omitted); the menu shows as active while one of its pages is open. `bleed` stretches the row edge to edge
 * under the shell header (the shell's main area has p-4 / sm:p-6). `end` sits at the right end (status chips).
 */
/** A link component other than wouter's (Proposals runs its own react-router inside the shell). */
export type TabLinkComponent = ComponentType<{ href: string; className?: string; children?: ReactNode; 'aria-current'?: 'page'; 'data-testid'?: string }>;

export function ModuleTabs({
  tabs, more = [], moreLabel, moreAriaLabel, moreTestId = 'tab-more', label, end, bleed = false, className, location: locationOverride, linkComponent,
}: {
  tabs: ModuleTab[];
  more?: ModuleTab[];
  moreLabel?: string;
  /** Accessible name of the menu button (defaults to the label, or "More sections"). */
  moreAriaLabel?: string;
  moreTestId?: string;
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
  const groups: Array<{ group?: string; items: ModuleTab[] }> = [];
  for (const t of extra) {
    const last = groups[groups.length - 1];
    if (last && last.group === t.group) last.items.push(t);
    else groups.push({ group: t.group, items: [t] });
  }
  return (
    <div
      className={cn(
        'flex min-w-0 items-center border-b',
        bleed ? '-mx-4 -mt-4 mb-5 bg-background px-2 sm:-mx-6 sm:-mt-6 sm:px-4' : 'mb-5',
        className,
      )}
      data-module-tabs
    >
      <nav className="no-scrollbar -mb-px flex min-w-0 flex-1 items-center gap-1 overflow-x-auto" aria-label={label}>
        {shown.map((t) => {
          const active = isTabActive(t, location);
          return (
            <TabLink key={t.href} href={t.href} className={cn('module-tab', tabClass(active))} aria-current={active ? 'page' : undefined} data-testid={t.testId ?? `tab-${slug(t.label)}`}>
              {t.icon && <t.icon className="size-4" />}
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
            <DropdownMenuContent align="end" className="min-w-52">
              {groups.map((g, i) => (
                <div key={`${g.group ?? ''}-${i}`}>
                  {i > 0 && <DropdownMenuSeparator />}
                  {g.group && <DropdownMenuLabel className="text-xs font-medium text-muted-foreground">{g.group}</DropdownMenuLabel>}
                  {g.items.map((t) => (
                    <DropdownMenuItem key={t.href} asChild className={cn(isTabActive(t, location) && 'bg-accent text-accent-foreground')}>
                      <TabLink href={t.href} data-testid={t.testId ?? `tab-${slug(t.label)}`}>
                        {t.icon && <t.icon className="size-4" />}
                        {t.label}
                      </TabLink>
                    </DropdownMenuItem>
                  ))}
                </div>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </nav>
      {end && <div className="flex shrink-0 items-center pl-3">{end}</div>}
    </div>
  );
}
