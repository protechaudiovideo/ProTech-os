// Small shared pieces for the money and service pages (docs/features/money-service.md): formatting, the action
// helper (toast + refresh), status chips and the native select style the CRM pages use.
import type { ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useAuth } from '@/hooks/use-auth';
import { useToast } from '@/hooks/use-toast';
import { ApiError } from '@/lib/api';
import { cn } from '@/lib/utils';

export const usd = (cents: number | null | undefined) =>
  cents == null ? '—' : (cents / 100).toLocaleString('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: 2 });
export const shortDay = (ymd: string | null | undefined) =>
  ymd ? new Date(ymd.length === 10 ? `${ymd}T12:00:00` : ymd).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' }) : '—';
export const longDay = (ymd: string | null | undefined) =>
  ymd ? new Date(ymd.length === 10 ? `${ymd}T12:00:00` : ymd).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : '—';
export const errorText = (err: unknown) => (err instanceof ApiError ? err.message : 'Something went wrong.');
export const hours = (minutes: number) => `${(minutes / 60).toFixed(minutes % 60 === 0 ? 0 : 2)} h`;
export const todayYmd = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
export const nativeSelect = 'h-9 w-full rounded-md border border-input bg-background px-2 text-sm shadow-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';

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

export function Chip({ tone = 'muted', children, testId }: { tone?: 'muted' | 'warn' | 'bad' | 'good' | 'info'; children: ReactNode; testId?: string }) {
  const cls = {
    muted: 'bg-muted text-muted-foreground',
    warn: 'bg-amber-500/15 text-amber-800 dark:text-amber-300',
    bad: 'bg-red-500/15 text-red-800 dark:text-red-300',
    good: 'bg-emerald-500/15 text-emerald-800 dark:text-emerald-300',
    info: 'bg-sky-500/15 text-sky-800 dark:text-sky-300',
  }[tone];
  return <span className={cn('inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium', cls)} data-testid={testId}>{children}</span>;
}

export const MILESTONE_TONE: Record<string, 'muted' | 'warn' | 'bad' | 'good' | 'info'> = { not_invoiced: 'muted', invoiced: 'info', paid: 'good', overdue: 'bad' };
