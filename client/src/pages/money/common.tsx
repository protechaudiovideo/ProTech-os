// Small shared pieces for the money and service pages (docs/features/money-service.md): formatting, the action
// helper (toast + refresh), status chips and the native select style the CRM pages use.
import { Input } from '@/components/ui/input';
import { Search } from 'lucide-react';
import { scrollPageTop } from '@/lib/scroll-page';
import type { ComponentProps, ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useAuth } from '@/hooks/use-auth';
import { useToast } from '@/hooks/use-toast';
import { ApiError } from '@/lib/api';
import { Tag } from '../clean-kit';

export const usd = (cents: number | null | undefined) =>
  cents == null ? '—' : (cents / 100).toLocaleString('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: 2 });
export const shortDay = (ymd: string | null | undefined) =>
  ymd ? new Date(ymd.length === 10 ? `${ymd}T12:00:00` : ymd).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' }) : '—';
export const longDay = (ymd: string | null | undefined) =>
  ymd ? new Date(ymd.length === 10 ? `${ymd}T12:00:00` : ymd).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : '—';
export const errorText = (err: unknown) => (err instanceof ApiError ? err.message : 'Something went wrong.');
export const hours = (minutes: number) => `${(minutes / 60).toFixed(minutes % 60 === 0 ? 0 : 2)} h`;
export const todayYmd = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
export const nativeSelect = 'h-9 w-full rounded-lg border border-input bg-background px-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';

/** Admins and Account Balances users see business finances (MNY-002; the server enforces it). */
export function useSeesFinances() {
  const { user } = useAuth();
  return !!user && (user.isAdmin || ((user.access as Record<string, string>).balances ?? 'none') !== 'none');
}

/** Runs an action, toasts the result and refreshes money, service, job and lifecycle queries. */
export function useAct() {
  const qc = useQueryClient();
  const { toast } = useToast();
  return async <T,>(fn: () => Promise<T>, title: string | null): Promise<T | undefined> => {
    try {
      const out = await fn();
      if (title) toast({ title });
      await qc.invalidateQueries({ predicate: (q) => /^\/api\/(money|service|lifecycle|jobs)/.test(String(q.queryKey[0] ?? '')) });
      return out;
    } catch (err) {
      toast({ title: 'Not done', description: errorText(err), variant: 'destructive' });
      return undefined;
    }
  };
}

/** A small, soft status pill (the clean-kit Tag). */
export function Chip({ tone = 'muted', children, testId }: { tone?: 'muted' | 'warn' | 'bad' | 'good' | 'info'; children: ReactNode; testId?: string }) {
  return <Tag tone={tone} testId={testId}>{children}</Tag>;
}

export const MILESTONE_TONE: Record<string, 'muted' | 'warn' | 'bad' | 'good' | 'info'> = { not_invoiced: 'muted', issued: 'warn', invoiced: 'info', paid: 'good', overdue: 'bad' };

export function PageSearch({ onChange, ...props }: ComponentProps<'input'>) {
  return (
    <div className="relative flex min-w-0 flex-1 items-center">
      <Search aria-hidden className="pointer-events-none absolute left-3 z-10 size-4 text-ink-muted" />
      <Input type="search" {...props} onChange={event => {
        onChange?.(event);
        scrollPageTop();
      }} className="min-w-0 pl-9" />
    </div>
  );
}
