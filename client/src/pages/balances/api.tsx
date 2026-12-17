// The module's calls: the app's GET /api/account-data, POST /api/account-refresh and POST /api/{snapav,origin}/pay,
// now under /api/balances (server/balances/routes.ts).
import { useQuery } from '@tanstack/react-query';
import { formatDistanceToNow } from 'date-fns';
import { useEffect, useState } from 'react';
import { ApiError, get, post } from '@/lib/api';
import { useAuth } from '@/hooks/use-auth';
import type { BalancesView, PayRequest, PayResult, RunView, SiteId } from '@shared/balances/types';

export const BALANCES_KEY = ['/api/balances'];

export function useBalances(opts: { poll?: boolean; recheck?: boolean } = {}) {
  return useQuery<BalancesView>({
    queryKey: BALANCES_KEY,
    queryFn: () => get<BalancesView>('/api/balances'),
    refetchOnMount: opts.recheck ? 'always' : true,
    // Per-site progress after Refresh All / Run now: poll while a site is queued, running or paying.
    refetchInterval: (q) => {
      const d = q.state.data;
      return opts.poll || d?.sites.some((s) => s.running || s.queued || s.paying) ? 3000 : false;
    },
  });
}

export function useBalancesLevel() {
  const { user } = useAuth();
  const level = user?.access?.balances ?? 'none';
  return { canRefresh: level === 'edit' || level === 'manage', canManage: level === 'manage' };
}

export const queueAll = () => post<BalancesView>('/api/balances/refresh');
export const runSite = (site: SiteId, trigger: 'refresh' | 'manual') =>
  post<{ status: string; detail: string; run: RunView | null }>(`/api/balances/sites/${site}/run`, { trigger });
/** A payment the site answered (even with an error, 502) comes back as a PayResult; other refusals throw. */
export async function payInvoices(site: SiteId, body: PayRequest): Promise<PayResult> {
  const res = await fetch(`/api/balances/sites/${site}/pay`, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => null);
  if (res.ok || (res.status === 502 && data && 'status' in data)) return data as PayResult;
  throw new ApiError(res.status, (data && typeof data === 'object' && 'error' in data && String(data.error)) || `Request failed (${res.status})`, data?.code);
}

export function TimeAgo({ date }: { date: string | null }) {
  const [str, setStr] = useState('');
  useEffect(() => {
    if (!date) {
      setStr('never');
      return;
    }
    const update = () => setStr(formatDistanceToNow(new Date(date), { addSuffix: true }));
    update();
    const id = setInterval(update, 60_000); // BAL-002: updates every minute
    return () => clearInterval(id);
  }, [date]);
  return <span>{str}</span>;
}
