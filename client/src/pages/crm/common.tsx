// Shared bits for the Customers (CRM) screens: types, sub-navigation, formatting and paging.
import { useEffect, useState } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useAuth } from '@/hooks/use-auth';
import { atLeast, type AccessLevel } from '@shared/modules';
import { ModuleTabs, type ModuleTab } from '@/components/page-chrome';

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
  id: string; customerId: string | null; title: string; stage: string; source: string | null; notes: string | null; status: 'open' | 'won' | 'lost';
  stageChangedAt: string; ownerUserId: string | null; ownerName: string | null; estimatedValueCents: number | null; closedReason: string | null;
  customerName?: string | null; nextFollowUp?: string | null; followUps?: FollowUp[];
}
export interface Project {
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
  const tabs: ModuleTab[] = [
    { href: '/customers', label: 'Customers', testId: 'tab-crm-customers' },
    { href: '/pipeline', label: 'Pipeline', testId: 'tab-crm-pipeline' },
    { href: '/follow-ups', label: 'Follow-ups', testId: 'tab-crm-follow-ups' },
    // Renamed from "Projects" (D-41): these are D-Tools projects; the sidebar's Projects module is separate.
    { href: '/projects', label: 'D-Tools projects', testId: 'tab-crm-projects' },
    { href: '/products', label: 'Products', testId: 'tab-crm-products' },
    { href: '/crm/d-tools', label: 'D-Tools and review', testId: 'tab-crm-d-tools', hidden: !canManage(level) },
    { href: '/crm/job-links', label: 'Job links', testId: 'tab-crm-job-links', hidden: !canManage(level) },
  ];
  return <ModuleTabs tabs={tabs} label="Customers sections" bleed={top} />;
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

/** Shows a small "D-Tools" tag on records that are kept in step with D-Tools. */
export function DToolsTag({ show }: { show: boolean }) {
  if (!show) return null;
  return <span className="shrink-0 whitespace-nowrap rounded border px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wide text-muted-foreground" title="Kept in step with D-Tools. Change it in D-Tools.">D-Tools</span>;
}

export function useDebounced<T>(value: T, ms = 250) {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}
