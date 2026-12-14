// Shared bits of the Parking tickets pages (docs/features/parking-tickets.md).
import { Camera, List, Settings } from 'lucide-react';
import { ModuleTabs } from '@/components/page-chrome';
import { useAuth } from '@/hooks/use-auth';
import { ApiError } from '@/lib/api';
import { cn } from '@/lib/utils';
import type { ParkingStatus, ParkingTicketView } from '@shared/parking-tickets';

export const errorText = (err: unknown) => (err instanceof ApiError ? err.message : err instanceof Error ? err.message : 'Please try again.');

export function useParkingAccess() {
  const { user } = useAuth();
  const level = user?.access.parkingtickets ?? 'none';
  return { capture: ['edit', 'manage'].includes(level), manage: level === 'manage', admin: !!user?.isAdmin };
}

export function ParkingTabs() {
  const a = useParkingAccess();
  return (
    <ModuleTabs
      label="Parking tickets sections"
      bleed
      tabs={[
        { href: '/parking-tickets', label: a.manage ? 'Tickets' : 'My tickets', icon: List, active: 'exact', testId: 'tab-parking-list' },
        { href: '/parking-tickets/new', label: 'New ticket', icon: Camera, testId: 'tab-parking-new', hidden: !a.capture },
        { href: '/parking-tickets/settings', label: 'Settings', icon: Settings, testId: 'tab-parking-settings', hidden: !a.manage },
      ]}
    />
  );
}

const TONE: Record<ParkingStatus, string> = {
  new: 'bg-muted text-foreground',
  needs_review: 'bg-amber-500/15 text-amber-800 dark:text-amber-300',
  awaiting_approval: 'bg-amber-500/15 text-amber-800 dark:text-amber-300',
  ready_to_pay: 'bg-sky-500/15 text-sky-800 dark:text-sky-300',
  sent_to_penny: 'bg-violet-500/15 text-violet-800 dark:text-violet-300',
  paid: 'bg-emerald-500/15 text-emerald-800 dark:text-emerald-300',
  failed: 'bg-destructive/15 text-destructive',
  disputed: 'bg-muted text-foreground',
  void: 'bg-muted text-muted-foreground',
};

export function StatusBadge({ t }: { t: Pick<ParkingTicketView, 'status' | 'statusLabel' | 'id'> }) {
  return <span className={cn('inline-flex shrink-0 items-center rounded-md px-1.5 py-px text-[11px] font-medium leading-4', TONE[t.status])} data-testid={`status-ticket-${t.id}`}>{t.statusLabel}</span>;
}

export function DueBadge({ t }: { t: Pick<ParkingTicketView, 'dueState' | 'id'> }) {
  if (!t.dueState) return null;
  return (
    <span className={cn('inline-flex shrink-0 items-center rounded-md px-1.5 py-px text-[11px] font-medium leading-4', t.dueState === 'overdue' ? 'bg-danger-soft text-danger' : 'bg-amber-500/15 text-amber-800 dark:text-amber-300')} data-testid={`due-ticket-${t.id}`}>
      {t.dueState === 'overdue' ? 'Overdue' : 'Due soon'}
    </span>
  );
}

export const shortDate = (iso: string) => new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
export const when = (iso: string) => new Date(iso).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
export const dayText = (d: string | null) => (d ? new Date(`${d}T12:00:00`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : '');
