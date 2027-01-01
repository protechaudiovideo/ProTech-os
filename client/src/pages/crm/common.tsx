import { useRouteSection } from '@/shell/useRouteReveal';
// Shared bits for the Customers (CRM) screens: types, sub-navigation, formatting and paging.
import { peerRow } from '@/components/ui/peer-row';
import { useEffect, useRef, useState } from 'react';
import { useIsPhone } from '@/components/ds/use-phone';
import { ChevronLeft, ChevronRight, ChevronDown, Users, Columns3, CalendarCheck } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useAuth } from '@/hooks/use-auth';
import { atLeast, type AccessLevel } from '@shared/modules';
import { ModuleTabs, TabStripNav, type ModuleTab } from '@/components/page-chrome';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { choiceMarker, choiceTrack } from '@/components/ui/collection-styles';
import { useSelectionTravel } from '@/components/ui/sliding-highlight';
import { cn } from '@/lib/utils';

export interface CustomerRow {
  id: string; kind: 'residential' | 'commercial'; displayName: string; email: string | null; phone: string | null; mobile: string | null;
  number: string | null; source: string; isActive: boolean; city: string | null; openLeads: number; lastActivityAt?: string | null;
}
export interface Customer {
  id: string; kind: 'residential' | 'commercial'; displayName: string; companyName: string | null; firstName: string | null; lastName: string | null;
  email: string | null; secondaryEmail: string | null; phone: string | null; mobile: string | null; website: string | null; number: string | null;
  notes: string | null; isActive: boolean; source: string; dtoolsId: string | null; dtoolsSyncedAt: string | null; createdAt: string;
  mergedIntoId: string | null; removedAt: string | null;
}
export interface Property {
  id: string; customerId: string; label: string | null; address1: string; address2: string | null; city: string | null; state: string | null;
  postalCode: string | null; country: string | null; notes: string | null; isBilling: boolean; dtoolsKey: string | null;
}
export interface Contact {
  id: string; customerId: string; name: string; email: string | null; phone: string | null; mobile: string | null; role: string | null;
  notes: string | null; isPrimary: boolean; dtoolsId: string | null;
}
export interface FollowUp { id: string; leadId: string; dueOn: string; assigneeUserId: string | null; note: string | null; doneAt: string | null }
export interface Lead {
  lossChoice?: 'lost' | 'client_declined' | null;
  id: string; customerId: string | null; title: string; stage: string; source: string | null; notes: string | null; status: 'open' | 'won' | 'lost';
  stageChangedAt: string; ownerUserId: string | null; ownerName: string | null; estimatedValueCents: number | null; closedReason: string | null;
  customerName?: string | null; nextFollowUp?: string | null; followUps?: FollowUp[];
}
export interface Project {
  displayProjectName?: string;
  siteAddress?: string | null;
  id: string; customerId: string | null; name: string; number: string | null; status: string; dtoolsId: string | null; dtoolsStage: string | null;
  dtoolsStageGroup: string | null; priceCents: number | null; projectManager: string | null; completedAt: string | null; dtoolsCreatedAt: string | null;
  dtoolsModifiedAt: string | null; createdAt: string; customerName?: string | null;
}
export interface TimelineItem {
  id: string; kind: string; occurredAt: string; title: string; body: string | null; module: string | null; actorName: string | null; projectName: string | null;
}
export interface Stage { key: string; label: string; optional: boolean }
export interface Paged<T> { items: T[]; total: number; page: number; pageSize: number }

export function useCrmLevel(): AccessLevel {
  const { user } = useAuth();
  return (user?.access.crm ?? 'none') as AccessLevel;
}
export const canEdit = (l: AccessLevel) => atLeast(l, 'edit');
export const canManage = (l: AccessLevel) => atLeast(l, 'manage');

export const money = (cents: number | null | undefined) =>
  cents == null ? '—' : (cents / 100).toLocaleString('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: cents % 100 === 0 ? 0 : 2 });
export const day = (iso: string | null | undefined) => (iso ? new Date(iso.length === 10 ? `${iso}T12:00:00` : iso).toLocaleDateString() : '—');
/** "3 days ago" style, for list columns. */
export const ago = (iso: string | null | undefined) => {
  if (!iso) return '—';
  const days = Math.floor((Date.now() - new Date(iso).getTime()) / 86_400_000);
  if (days <= 0) return 'Today';
  if (days === 1) return 'Yesterday';
  if (days < 30) return `${days} days ago`;
  return new Date(iso).toLocaleDateString();
};
export const dateTime = (iso: string) => new Date(iso).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });
export const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
export const fullAddress = (p: Pick<Property, 'address1' | 'address2' | 'city' | 'state' | 'postalCode'>) =>
  [p.address1, p.address2, [p.city, [p.state, p.postalCode].filter(Boolean).join(' ')].filter(Boolean).join(', ')].filter(Boolean).join(', ');

/**
 * Sub-navigation shared by every CRM screen: the shared module tabs. `top` puts them edge to edge above the page
 * title, like every other module; without it they sit inline under the title (the project page).
 */
export function CrmNav({ top = false }: { top?: boolean }) {
  const level = useCrmLevel();
  const { user } = useAuth();
  const phone = useIsPhone();
  const tabs: ModuleTab[] = [
    { href: '/customers', label: 'Clients', icon: phone ? Users : undefined, testId: 'tab-crm-customers' },
    { href: '/pipeline', label: 'Pipeline', icon: phone ? Columns3 : undefined, testId: 'tab-crm-pipeline' },
    { href: '/follow-ups', label: 'Follow-ups', icon: phone ? CalendarCheck : undefined, testId: 'tab-crm-follow-ups' },
    // The jobs list (D-51: no longer called "D-Tools projects"); the sidebar's Projects module is separate.
    { href: '/projects', label: 'Projects', testId: 'tab-crm-projects' },
    { href: '/products', label: 'Products', testId: 'tab-crm-products' },
    { href: '/crm/review', label: 'Review', group: 'Review & setup', testId: 'tab-crm-review', hidden: !canManage(level) },
    { href: '/job-settings', label: 'Job settings', group: 'Review & setup', testId: 'tab-crm-job-settings', hidden: !user?.isAdmin && user?.access.projects !== 'manage' },
    { href: '/crm/job-links', label: 'Job links', group: 'Review & setup', testId: 'tab-crm-job-links', hidden: !canManage(level) },
  ];
  return <ModuleTabs fixedPhoneTabs={3} tabs={tabs} label="Clients sections" bleed={top} />;
}

export function Pager({ page, pageSize, total, onPage }: { page: number; pageSize: number; total: number; onPage: (p: number) => void }) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  if (pages <= 1) return <p className="px-4 py-3 text-sm text-muted-foreground">{total} {total === 1 ? 'result' : 'results'}</p>;
  return (
    <div className="flex items-center justify-between gap-2 px-4 py-3 text-sm text-muted-foreground">
      <span>{(page - 1) * pageSize + 1}–{Math.min(page * pageSize, total)} of {total}</span>
      <div className="flex gap-1">
        <Button variant="outline" size="icon" aria-label="Previous page" disabled={page <= 1} onClick={() => onPage(page - 1)}><ChevronLeft /></Button>
        <Button variant="outline" size="icon" aria-label="Next page" disabled={page >= pages} onClick={() => onPage(page + 1)} data-testid="button-next-page"><ChevronRight /></Button>
      </div>
    </div>
  );
}

export function useDebounced<T>(value: T, ms = 250) {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

/** These sections use URL-aware page navigation. Keep the first two destinations
 * visible on phones and expose the active secondary section even on a deep link. */
export function HubSections<T extends string>({ label, tabs, current, choose, prefix }: {
  label: string;
  tabs: { key: T; label: string; show: boolean; count?: number | null }[];
  current: T;
  choose: (key: T) => void;
  prefix: string;
}) {
  const phone = useIsPhone();
  const [expanded, setExpanded] = useState(false);
  const more = useRef<HTMLButtonElement>(null);
  const [track, setTrack] = useState<HTMLDivElement | null>(null);
  useSelectionTravel(track, current);
  useRouteSection(current);
  const visible = tabs.filter(t => t.show);
  // The shared strip follows a phone or touch selection. Also reveal a deep
  // link on a narrow desktop, moving only the row and never the document.
  useEffect(() => {
    if (phone || !track) return;
    const strip = track.parentElement;
    const selected = track.querySelector<HTMLElement>('[aria-current="page"]');
    if (!strip || !selected || strip.scrollWidth <= strip.clientWidth) return;
    const rect = selected.getBoundingClientRect();
    const bounds = strip.getBoundingClientRect();
    if (rect.left < bounds.left || rect.right > bounds.right) {
      strip.scrollLeft += rect.left - bounds.left - (bounds.width - rect.width) / 2;
    }
  }, [current, phone, track, visible.length]);
  const rest = phone ? visible.slice(2) : [];
  const active = rest.find(t => t.key === current);
  const layout = 'min-w-0 whitespace-normal';
  const marker = (selected: boolean) => (
    <span aria-hidden data-glass-highlight={selected ? '' : undefined}
      className={cn('pointer-events-none absolute inset-0 rounded-[inherit]', choiceMarker, !selected && 'invisible')} />
  );
  const name = (t: typeof visible[number]) => (
    <span className={cn('relative z-20', !phone && 'min-w-0 text-label')}>
      {t.label}{t.count != null && <>{' '}<span className="text-xs tabular-nums text-ink-muted">{t.count}</span></>}
    </span>
  );
  // Keep the disclosure panel outside the track so its two-column layout
  // cannot stretch the trigger or the other labels. The nav owns scrolling.
  return (
    <Collapsible open={expanded && !!rest.length} onOpenChange={setExpanded} className={phone ? 'mb-3' : 'mb-5'}>
      {/* Let both gutters yield before squeezing a selected long label. */}
      <TabStripNav activeKey={current} aria-label={label}
        className="overflow-x-auto max-md:-mx-2 max-md:flex max-md:before:w-2 max-md:after:w-2">
        <div ref={setTrack} className={cn('relative isolate grid grid-flow-col max-md:shrink-0', choiceTrack)}>
          {(phone ? visible.slice(0, 2) : visible).map(t => (
            <Button surface="section-tab" key={t.key} type="button" aria-current={current === t.key ? 'page' : undefined}
              className={layout} data-testid={prefix + t.key} onClick={() => { setExpanded(false); choose(t.key); }}>
              {marker(current === t.key)}
              {name(t)}
            </Button>
          ))}
          {!!rest.length && (
            <CollapsibleTrigger asChild>
              <Button ref={more} type="button" surface="section-tab" data-testid="crm-more-sections" className={cn(layout, 'group')}
                aria-current={active ? 'page' : undefined} aria-label={active ? 'More sections, ' + active.label : 'More sections'}>
                {marker(!!active)}
                <span className="relative z-20">{active?.label ?? 'More'}</span>
                <ChevronDown aria-hidden className="relative z-20 size-3.5 shrink-0 motion-safe:transition-transform group-data-[state=open]:rotate-180" />
              </Button>
            </CollapsibleTrigger>
          )}
        </div>
      </TabStripNav>
      {!!rest.length && (
        <CollapsibleContent onKeyDown={event => {
          if (event.key === 'Escape') { setExpanded(false); more.current?.focus(); }
        }}>
          <div className={cn(peerRow('columns'), 'grid-cols-2 gap-1 p-1')}>
            {rest.map(t => (
              <Button key={t.key} type="button" variant={current === t.key ? 'outline' : 'ghost'}
                inset="tight" className="min-w-0 whitespace-normal" aria-current={current === t.key ? 'page' : undefined}
                data-testid={prefix + t.key} onClick={() => {
                  setExpanded(false);
                  more.current?.focus();
                  choose(t.key);
                }}>
                {name(t)}
              </Button>
            ))}
          </div>
        </CollapsibleContent>
      )}
    </Collapsible>
  );
}

export function ExtraActions({ children }: { children: React.ReactNode }) {
  const phone = useIsPhone();
  if (!phone) return <>{children}</>;
  return (
    <details className="group col-span-2 open:w-full [&:has(>div:empty)]:hidden">
      <Button asChild variant="outline" className="w-full cursor-pointer [&::-webkit-details-marker]:hidden">
        <summary data-testid="crm-more-actions">Actions <ChevronDown aria-hidden className="motion-safe:transition-transform group-open:rotate-180" /></summary>
      </Button>
      <div className={cn(peerRow('columns'), 'mt-1 grid-cols-2 gap-2 [&_:is(a,button)]:whitespace-normal')}>{children}</div>
    </details>
  );
}
