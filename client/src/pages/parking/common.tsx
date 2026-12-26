// Shared bits of the Parking tickets pages (docs/features/parking-tickets.md).
import { List, Settings } from 'lucide-react';
import { ModuleTabs } from '@/components/page-chrome';
import { useAuth } from '@/hooks/use-auth';
import { ApiError } from '@/lib/api';
import { StatusBadge, type StatusTone } from '@/components/ds/status-badge';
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
      label="Parking Tickets sections"
      bleed
      tabs={[
        { href: '/parking-tickets', label: a.manage ? 'Tickets' : 'My tickets', icon: List, active: 'exact', testId: 'tab-parking-list' },
        { href: '/parking-tickets/settings', label: 'Settings', icon: Settings, testId: 'tab-parking-settings', hidden: !a.manage },
      ]}
    />
  );
}

const TONE: Record<ParkingStatus, StatusTone> = {
  new: 'neutral',
  needs_review: 'warn',
  awaiting_approval: 'warn',
  ready_to_pay: 'info',
  sent_to_penny: 'info',
  paid: 'ok',
  failed: 'danger',
  disputed: 'neutral',
  void: 'neutral',
};

export function TicketStatus({ t }: { t: Pick<ParkingTicketView, 'status' | 'statusLabel' | 'id'> }) {
  return <StatusBadge tone={TONE[t.status]} density="compact" dot={false} testId={`status-ticket-${t.id}`}>{t.statusLabel}</StatusBadge>;
}

export function DueBadge({ t }: { t: Pick<ParkingTicketView, 'dueState' | 'id'> }) {
  if (!t.dueState) return null;
  return (
    <StatusBadge tone={t.dueState === 'overdue' ? 'danger' : 'warn'} density="compact" dot={false} testId={`due-ticket-${t.id}`}>
      {t.dueState === 'overdue' ? 'Overdue' : 'Due soon'}
    </StatusBadge>
  );
}

export const shortDate = (iso: string) => new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
export const when = (iso: string) => new Date(iso).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
export const dayText = (d: string | null) => (d ? new Date(`${d}T12:00:00`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : '');
