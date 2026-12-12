// Shared bits for the Customers (CRM) screens: types, sub-navigation, formatting and paging.
import { useEffect, useState } from 'react';
import { Link, useLocation } from 'wouter';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useAuth } from '@/hooks/use-auth';
import { atLeast, type AccessLevel } from '@shared/modules';
import { cn } from '@/lib/utils';

export interface CustomerRow {
  id: string; kind: 'residential' | 'commercial'; displayName: string; email: string | null; phone: string | null; mobile: string | null;
  number: string | null; source: string; isActive: boolean; city: string | null; openLeads: number;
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
export const dateTime = (iso: string) => new Date(iso).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });
export const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
export const fullAddress = (p: Pick<Property, 'address1' | 'address2' | 'city' | 'state' | 'postalCode'>) =>
  [p.address1, p.address2, [p.city, [p.state, p.postalCode].filter(Boolean).join(' ')].filter(Boolean).join(', ')].filter(Boolean).join(', ');

/** Sub-navigation shared by every CRM screen. */
export function CrmNav() {
  const [location] = useLocation();
  const level = useCrmLevel();
  const tabs = [
    { href: '/customers', label: 'Customers', id: 'customers' },
    { href: '/pipeline', label: 'Pipeline', id: 'pipeline' },
    { href: '/follow-ups', label: 'Follow-ups', id: 'follow-ups' },
    // Renamed from "Projects" (D-41): these are D-Tools projects; the sidebar's Projects module is separate.
    { href: '/projects', label: 'D-Tools projects', id: 'projects' },
    { href: '/products', label: 'Products', id: 'products' },
    ...(canManage(level) ? [{ href: '/crm/d-tools', label: 'D-Tools and review', id: 'd-tools' }, { href: '/crm/job-links', label: 'Job links', id: 'job-links' }] : []),
  ];
  return (
    <nav className="-mx-1 mb-5 flex gap-1 overflow-x-auto border-b pb-px" aria-label="Customers sections">
      {tabs.map((t) => {
        const active = location === t.href || location.startsWith(`${t.href}/`);
        return (
          <Link
            key={t.href}
            href={t.href}
            className={cn('whitespace-nowrap border-b-2 px-3 py-2 text-sm font-medium', active ? 'border-primary text-foreground' : 'border-transparent text-muted-foreground hover:text-foreground')}
            data-testid={`tab-crm-${t.id}`}
          >
            {t.label}
          </Link>
        );
      })}
    </nav>
  );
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
