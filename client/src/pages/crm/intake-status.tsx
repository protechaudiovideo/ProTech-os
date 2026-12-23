import { Link } from 'wouter';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, CheckCircle2, ChevronRight, Inbox } from 'lucide-react';
import type { InquiryStatus } from '@shared/inquiries';
import { LoadError } from '@/components/load-error';
import { useAuth } from '@/hooks/use-auth';
import { cn } from '@/lib/utils';
import { canEdit, useCrmLevel } from './common';

export const inquiryApi = '/api/crm/inquiries';
export const inquiryPage = '/pipeline?inquiries=';
export const original = (id: string) => '/pipeline?inquiry=' + encodeURIComponent(id);
export function useInquiryRefresh() {
  const qc = useQueryClient();
  return () =>
    qc.invalidateQueries({ predicate: (q) => /^\/api\/(?:crm|today|service)\b/.test(String(q.queryKey[0])) });
}
export function useCanReadInquiries() {
  const { user } = useAuth();
  return canEdit(useCrmLevel()) && user?.kind !== 'device' && user?.role.toLowerCase() !== 'technician';
}
export function useInquiryStatus() {
  const allowed = useCanReadInquiries();
  return useQuery<InquiryStatus>({ queryKey: [inquiryApi + '/status'], enabled: allowed, refetchInterval: 60_000 });
}

/** Visible even when there are no callbacks. An absent or delayed connection
 * means the inbox or call log may contain work missing from Today's list. */
export function IntakeStatus() {
  const allowed = useCanReadInquiries();
  const q = useInquiryStatus();
  if (!allowed) return null;
  if (q.error) return <LoadError label="inquiry sources" error={q.error} retry={() => void q.refetch()} />;
  if (!q.data)
    return (
      <p className="py-3 text-small text-ink-muted" role="status">
        Checking inquiry sources…
      </p>
    );
  const { sources, reviewCount } = q.data;
  const connected = sources.filter((s) => s.status === 'connected').length;
  const broken = sources.some((s) => s.status === 'error' || s.status === 'stale');
  const ready = connected === sources.length;
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-x-4 text-small" data-testid="inquiry-status">
      <Link
        href={inquiryPage + (reviewCount ? 'review' : 'all')}
        className="inline-flex min-h-11 items-center gap-1.5 font-semibold text-brand"
      >
        <Inbox className="size-4" />
        {reviewCount ? `Review ${reviewCount} ${reviewCount === 1 ? 'inquiry' : 'inquiries'}` : 'All inquiries'}
        <ChevronRight className="size-4" />
      </Link>
      <Link
        href={inquiryPage + 'sources'}
        className="inline-flex min-h-11 min-w-0 items-center gap-1.5 font-medium text-brand"
        data-testid="inquiry-sources-link"
      >
        {ready ? (
          <CheckCircle2 className="size-4 shrink-0 text-ok" />
        ) : (
          <AlertTriangle className={cn('size-4 shrink-0', broken ? 'text-danger' : 'text-warn')} />
        )}
        <span>
          {broken ? 'Check sources · ' : ''}
          {connected} of {sources.length} sources connected
        </span>
        <ChevronRight className="size-4 shrink-0" />
      </Link>
    </div>
  );
}
