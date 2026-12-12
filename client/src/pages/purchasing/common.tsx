// Shared bits for the Purchasing screens (plan 5.4; docs/features/purchasing.md): types, the section tabs,
// money/date formatting and small badges.
import type { ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ClipboardList, Inbox, LayoutGrid, Settings, Undo2, Wallet } from 'lucide-react';
import { ModuleTabs } from '@/components/page-chrome';
import { useAuth } from '@/hooks/use-auth';
import { useToast } from '@/hooks/use-toast';
import { ApiError } from '@/lib/api';
import { cn } from '@/lib/utils';

export interface Meta {
  vendors: string[];
  statuses: Array<{ key: string; label: string }>;
  shipTo: { primary: string; siteOption: string | null };
  seesAllCosts: boolean;
  canEdit: boolean;
  canApprove: boolean;
  tracking: string;
  inboundEmail: boolean;
}

export interface Request {
  id: string; projectId: string | null; projectItemId: string | null; source: string; status: string; itemName: string; brand: string | null;
  partNumber: string | null; quantity: number; isSundry: boolean; vendor: string | null; note: string | null; neededBy: string | null;
  requestedByName: string | null; orderId: string | null; unitCostCents: number | null; priceHidden: boolean;
  freeStock?: number; needed?: number | null; routeNote?: string | null; fallbacks?: string[];
}

export interface Timing { installDate: string | null; orderBy: string | null; courierBy: string | null; recheckOn: string | null; state: string; label: string; courier: boolean }

export interface JobBlock {
  projectId: string; name: string; jobName: string; coreProjectId: string | null; customerName: string | null; installDate: string | null; timing: Timing;
  gates: Array<{ key: string; ok: boolean; label: string }>; blocked: string[]; accepted: boolean; depositCleared: boolean; fromDTools: boolean; reconciled: boolean | null;
  requests: Request[]; fromInventory: Array<{ itemName: string; quantity: number; freeStock: number; note: string | null }>;
}

export interface Mismatch { kind: string; message: string; money?: boolean }

export interface Line {
  id: string; itemName: string; brand: string | null; partNumber: string | null; quantity: number; isSundry: boolean; quoted: boolean;
  placedQuantity: number | null; receivedQuantity: number; unitCostCents: number | null; placedUnitCostCents: number | null; priceHidden: boolean;
}

export interface Order {
  id: string; number: number; title: string; status: string; statusLabel: string; projectId: string | null; coreProjectId: string | null; jobName: string | null;
  customerName: string | null; vendor: string; vendorFallbacks: string[]; vendorNote: string | null; poName: string; shipToKind: string; shipToLabel: string;
  shipToAddress: { name: string; line1: string; line2?: string; city: string; state: string; postalCode: string } | null;
  courier: boolean; courierNote: string | null; paymentNote: string | null; expectedShipMethod: string | null; installDate: string | null; orderBy: string | null;
  approvedTotalCents: number | null; placedTotalCents: number | null; totalHidden: boolean; approvalReasons: string[]; approvalNotice: boolean;
  approvedAt: string | null; approvedByName: string | null; approvedAuto: boolean; declinedAt: string | null; declinedByName: string | null; decisionNote: string | null;
  claimedByName: string | null; claimedAt: string | null; claimExpiresAt: string | null; vendorOrderNumber: string | null; shipMethod: string | null;
  placedAt: string | null; placedByName: string | null; confirmationText: string | null; confirmationUrl: string | null; confirmationFileId: string | null;
  failureReason: string | null; mismatches: Mismatch[]; mismatchStatus: string; mismatchResolvedByName: string | null; dateMovedAt: string | null; dateMovedNote: string | null;
  createdByName: string | null; createdAt: string; updatedAt: string; lines?: Line[]; lineCount?: number; shipmentCount?: number;
}

export const money = (cents: number | null | undefined) =>
  cents == null ? '—' : (cents / 100).toLocaleString('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: 2 });
export const day = (ymd: string | null | undefined) =>
  ymd ? new Date(ymd.length === 10 ? `${ymd}T12:00:00` : ymd).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' }) : '—';
export const when = (iso: string | null | undefined) => (iso ? new Date(iso).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) : '—');
export const errorText = (err: unknown) => (err instanceof ApiError ? err.message : 'Something went wrong.');

export function useMeta() {
  return useQuery<Meta>({ queryKey: ['/api/purchasing/meta'] });
}

/** Runs an action, toasts the result and refreshes every purchasing query. */
export function useAct() {
  const qc = useQueryClient();
  const { toast } = useToast();
  return async (fn: () => Promise<unknown>, title: string) => {
    try {
      const out = await fn();
      toast({ title });
      await qc.invalidateQueries({ predicate: (q) => String(q.queryKey[0] ?? '').startsWith('/api/purchasing') });
      return out;
    } catch (err) {
      toast({ title: 'Not done', description: errorText(err), variant: 'destructive' });
      return undefined;
    }
  };
}

export function PurchasingTabs() {
  const { user } = useAuth();
  const admin = !!user?.isAdmin;
  return (
    <ModuleTabs
      label="Purchasing sections"
      bleed
      tabs={[
        { href: '/purchasing', label: 'To order', icon: ClipboardList, active: 'exact', testId: 'tab-purchasing-to-order' },
        { href: '/purchasing/orders', label: 'Orders', icon: LayoutGrid, testId: 'tab-purchasing-orders' },
        { href: '/purchasing/returns', label: 'Returns', icon: Undo2, testId: 'tab-purchasing-returns' },
        { href: '/purchasing/inbox', label: 'Vendor inbox', icon: Inbox, testId: 'tab-purchasing-inbox' },
        { href: '/purchasing/payment-run', label: 'Payment run', icon: Wallet, testId: 'tab-purchasing-payment-run', hidden: !admin },
        { href: '/purchasing/settings', label: 'Settings', icon: Settings, testId: 'tab-purchasing-settings', hidden: !admin },
      ]}
    />
  );
}

const STATUS_TONE: Record<string, string> = {
  prepared: 'bg-muted text-foreground',
  needs_approval: 'bg-amber-500/15 text-amber-800 dark:text-amber-300',
  approved: 'bg-sky-500/15 text-sky-800 dark:text-sky-300',
  claimed: 'bg-violet-500/15 text-violet-800 dark:text-violet-300',
  placed: 'bg-indigo-500/15 text-indigo-800 dark:text-indigo-300',
  shipped: 'bg-teal-500/15 text-teal-800 dark:text-teal-300',
  partial: 'bg-teal-500/15 text-teal-800 dark:text-teal-300',
  received: 'bg-emerald-500/15 text-emerald-800 dark:text-emerald-300',
  failed: 'bg-red-500/15 text-red-800 dark:text-red-300',
  declined: 'bg-red-500/10 text-red-800 dark:text-red-300',
  cancelled: 'bg-muted text-muted-foreground',
};

export function StatusPill({ status, label }: { status: string; label: string }) {
  return <span className={cn('inline-flex shrink-0 items-center rounded-full px-2 py-0.5 text-xs font-medium', STATUS_TONE[status] ?? 'bg-muted')} data-testid={`status-${status}`}>{label}</span>;
}

export function Chip({ tone = 'muted', children, testId }: { tone?: 'muted' | 'warn' | 'bad' | 'good'; children: ReactNode; testId?: string }) {
  const cls = {
    muted: 'bg-muted text-muted-foreground',
    warn: 'bg-amber-500/15 text-amber-800 dark:text-amber-300',
    bad: 'bg-red-500/15 text-red-800 dark:text-red-300',
    good: 'bg-emerald-500/15 text-emerald-800 dark:text-emerald-300',
  }[tone];
  return <span className={cn('inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium', cls)} data-testid={testId}>{children}</span>;
}

export const SOURCE_LABELS: Record<string, string> = {
  shortage: 'Short on the job', manual: 'Added by hand', technician: 'Flagged in the field', daily_report: 'Daily report', bot: 'From a bot',
};

export const TIMING_TONE: Record<string, 'muted' | 'warn' | 'bad' | 'good'> = { late: 'bad', courier: 'warn', due: 'warn', due_soon: 'warn', later: 'muted', no_date: 'muted' };

export const nativeSelect = 'h-9 rounded-md border border-input bg-background px-2 text-sm shadow-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';
