import { formatPhone } from '@shared/phone';
import { LayoutRow } from '@/components/ui/layout-stack';
// Customers → Review: the review list for matches the system won't guess. Until D-51 this page also showed the D-Tools
// import (connection test, Import now, recent imports); D-Tools is no longer used, so that part is gone.
import { LoadError } from '@/components/load-error';
import { useState } from 'react';
import { Link } from 'wouter';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Card, CardContent } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { useToast } from '@/hooks/use-toast';
import { ApiError, post } from '@/lib/api';
import { NotFoundPage, PageHeader } from '../main';
import { canManage, CrmNav, dateTime, useCrmLevel } from './common';

interface Review {
  id: string; source: string; sourceRef: string; label: string | null; reason: string; status: string; outcome: string | null; resolvedCustomerId: string | null; createdAt: string;
  details: { customerIds?: string[]; candidateIds?: string[]; key?: string; kind?: string; match?: Record<string, string> | null } | null;
  payload: { events?: Array<{ kind: string; title: string; occurredAt: string }> } | null;
}
interface ReviewPerson { id: string; name: string; number: string | null; email: string | null; phone: string | null; source: string; projects: number; mergedIntoId: string | null; removedAt: string | null }
interface ReviewList { items: Review[]; customers: ReviewPerson[]; counts: { pending: number; resolved: number; dismissed: number } }

const errorText = (err: unknown) => (err instanceof ApiError ? err.message : 'Something went wrong.');
const REASONS: Record<string, string> = {
  possible_duplicate: 'Possible duplicate', no_match: 'No customer found', several_matches: 'More than one customer matched', same_name_only: 'Same name, nothing else matched', same_address_only: 'Same address, different name',
};

/** Customers → Review (Customers "manage"): matches the system will not guess. D-51 took the D-Tools import off this page. */
export function ReviewPage() {
  const level = useCrmLevel();
  if (!canManage(level)) return <NotFoundPage />;
  return (
    <>
    <CrmNav top />
    <div className="mx-auto max-w-6xl">
      <PageHeader title="Review" description="Matches the system would not guess. Nothing is merged, removed or attached until you choose." />
      <ReviewSection />
    </div>
    </>
  );
}

type Resolve = { customerId?: string; outcome?: 'different' | 'same_person' | 'removed'; keepCustomerId?: string; removeCustomerIds?: string[] };

function ReviewSection() {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [status, setStatus] = useState<'pending' | 'resolved' | 'dismissed'>('pending');
  const key = `/api/crm/reviews?status=${status}`;
  const { data, error, refetch } = useQuery<ReviewList>({ queryKey: [key] });
  const [picked, setPicked] = useState<Record<string, string>>({});
  const refresh = () => qc.invalidateQueries({ predicate: (q) => String(q.queryKey[0]).startsWith('/api/crm') });
  const act = useMutation({
    mutationFn: ({ id, action, body }: { id: string; action: 'resolve' | 'dismiss'; body?: Resolve }) => post(`/api/crm/reviews/${id}/${action}`, body ?? {}),
    onSuccess: refresh,
    onError: (err) => toast({ title: 'Not saved', description: errorText(err), variant: 'destructive' }),
  });
  const people = new Map((data?.customers ?? []).map((c) => [c.id, c]));
  const items = data?.items ?? [];
  const who = (id: string | null) => (id ? people.get(id) : undefined);
  const nameOf = (id: string | null) => { const c = who(id); return c ? `${c.name}${c.number ? ` (${c.number})` : ''}` : 'a customer'; };

  if (error) return <LoadError label="the review list" error={error} retry={() => void refetch()} />;
  if (!data) return <p role="status">Loading reviews…</p>;
  return (
    <section>
      <div className="mb-3 flex flex-wrap items-end justify-between gap-2">
        <h2 className="text-lg font-semibold">Review list</h2>
        <Select value={status} onValueChange={(v) => setStatus(v as typeof status)}>
          <SelectTrigger className="w-44" aria-label="Show"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="pending">To review ({data?.counts.pending ?? 0})</SelectItem>
            <SelectItem value="resolved">Resolved ({data?.counts.resolved ?? 0})</SelectItem>
            <SelectItem value="dismissed">Dismissed ({data?.counts.dismissed ?? 0})</SelectItem>
          </SelectContent>
        </Select>
      </div>
      <Card density="compact">
        <CardContent className="divide-y p-0">
          {items.length === 0 && <p className="py-10 text-center text-sm text-muted-foreground" data-testid="text-no-reviews">{status === 'pending' ? 'No matches to review.' : status === 'resolved' ? 'No resolved matches.' : 'No dismissed matches.'}</p>}
          {items.map((r) => {
            const isImport = r.source.startsWith('import:');
            const ids = [...(r.details?.customerIds ?? []), ...(r.details?.candidateIds ?? [])];
            const events = r.payload?.events ?? [];
            const choice = picked[r.id] ?? '';
            return (
              <div key={r.id} className="space-y-2 px-4 py-3 text-sm" data-testid={`row-review-${r.id}`}>
                <LayoutRow>
                  <Badge variant="outline">{REASONS[r.reason] ?? r.reason}</Badge>
                  <span className="text-xs text-muted-foreground">{isImport ? (r.source === 'import:notion-kb' ? 'From the Notion Clients Knowledge Base' : `From ${r.source.slice(7)}`) : 'Customer records'} · {dateTime(r.createdAt)}</span>
                </LayoutRow>
                <div className="font-medium">{r.label}</div>
                {isImport && (
                  <div className="text-xs text-muted-foreground">
                    {events.length} {events.length === 1 ? 'entry' : 'entries'} waiting
                    {r.details?.match ? ` · looked for: ${Object.values(r.details.match).filter(Boolean).join(' · ') || 'nothing to match on'}` : ''}
                  </div>
                )}
                {ids.length > 0 && (
                  <ul className="space-y-1">
                    {ids.map((id) => {
                      const c = people.get(id);
                      return (
                        <li key={id}>
                          <Link href={`/customers/${id}`} className="hover:underline">{c?.name ?? 'Customer'}</Link>
                          <span className="text-xs text-muted-foreground">
                            {' '}{[c?.number, c?.email, formatPhone(c?.phone), c ? `${c.projects} ${c.projects === 1 ? 'project' : 'projects'}` : null].filter(Boolean).join(' · ')}
                          </span>
                        </li>
                      );
                    })}
                  </ul>
                )}
                {status === 'resolved' && (
                  <p className="text-xs text-muted-foreground" data-testid={`text-outcome-${r.id}`}>
                    {r.outcome === 'attached' ? `Added to ${nameOf(r.resolvedCustomerId)}.`
                      : r.outcome === 'same_person' ? `Same person. Kept ${nameOf(r.resolvedCustomerId)}; the other record is folded into it.`
                      : r.outcome === 'removed' ? `Removed from ProTech OS: ${ids.filter((id) => who(id)?.removedAt).map(nameOf).join(', ') || 'restored since'}.`
                      : 'Checked: different people.'}
                  </p>
                )}
                {status === 'pending' && isImport && (
                  <div className="flex flex-wrap items-center gap-2 max-sm:[&>button]:w-full">
                    <ReviewCustomerPicker value={choice} options={ids.map((id) => ({ id, name: nameOf(id) }))} onChange={(v) => setPicked({ ...picked, [r.id]: v })} />
                    <Button size="sm" disabled={!choice} onClick={() => act.mutate({ id: r.id, action: 'resolve', body: { customerId: choice } })} data-testid={`button-attach-${r.id}`}>Add to this customer</Button>
                    <Button size="sm" variant="ghost" onClick={() => act.mutate({ id: r.id, action: 'dismiss' })} data-testid={`button-dismiss-${r.id}`}>Not a customer, skip it</Button>
                  </div>
                )}
                {status === 'pending' && !isImport && (
                  <LayoutRow>
                    <Select value={choice} onValueChange={(v) => setPicked({ ...picked, [r.id]: v })}>
                      <SelectTrigger density="compact" className="w-60" aria-label="Which record" data-testid={`select-record-${r.id}`}><SelectValue placeholder="Pick a record" /></SelectTrigger>
                      <SelectContent>{ids.map((id) => <SelectItem key={id} value={id}>{nameOf(id)}</SelectItem>)}</SelectContent>
                    </Select>
                    <Button size="sm" disabled={!choice} onClick={() => act.mutate({ id: r.id, action: 'resolve', body: { outcome: 'same_person', keepCustomerId: choice } })} data-testid={`button-same-${r.id}`}>Same person, keep this one</Button>
                    <Button size="sm" variant="outline" disabled={!choice} onClick={() => act.mutate({ id: r.id, action: 'resolve', body: { outcome: 'removed', removeCustomerIds: [choice] } })} data-testid={`button-remove-${r.id}`}>Remove this one</Button>
                    <Button size="sm" variant="ghost" onClick={() => act.mutate({ id: r.id, action: 'resolve', body: { outcome: 'different' } })} data-testid={`button-different-${r.id}`}>Different people</Button>
                  </LayoutRow>
                )}
              </div>
            );
          })}
        </CardContent>
      </Card>
    </section>
  );
}

/** Pick from the candidates, or search all customers. */
function ReviewCustomerPicker({ value, options, onChange }: { value: string; options: Array<{ id: string; name: string }>; onChange: (v: string) => void }) {
  const [q, setQ] = useState('');
  const { data } = useQuery<{ items: Array<{ id: string; displayName: string; city: string | null }> }>({ queryKey: [`/api/crm/customers?active=all&q=${encodeURIComponent(q)}`], enabled: q.trim().length >= 2 });
  const all = [...options, ...(data?.items ?? []).filter((c) => !options.some((o) => o.id === c.id)).map((c) => ({ id: c.id, name: `${c.displayName}${c.city ? ` (${c.city})` : ''}` }))];
  return (
    <div className="flex min-w-0 flex-wrap gap-2 max-sm:w-full">
      <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search customers" aria-label="Search customers" density="compact" className="min-w-0 sm:w-44" />
      <Select value={value} onValueChange={onChange}>
        <SelectTrigger density="compact" className="min-w-0 sm:w-56" aria-label="Customer"><SelectValue placeholder="Pick the customer" /></SelectTrigger>
        <SelectContent>{all.map((o) => <SelectItem key={o.id} value={o.id}>{o.name}</SelectItem>)}</SelectContent>
      </Select>
    </div>
  );
}
