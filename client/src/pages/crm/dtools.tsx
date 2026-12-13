// D-Tools import status (read-only connection) and the review list for matches the system won't guess.
import { useState } from 'react';
import { Link } from 'wouter';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, CircleAlert, PlugZap, RefreshCw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { useToast } from '@/hooks/use-toast';
import { ApiError, post } from '@/lib/api';
import { NotFoundPage, PageHeader } from '../main';
import { canManage, CrmNav, dateTime, useCrmLevel } from './common';

interface SyncRun {
  id: string; trigger: string; startedAt: string; finishedAt: string | null; status: string; error: string | null;
  counts: Partial<Record<'clientsSeen' | 'customersCreated' | 'customersUpdated' | 'customersUnchanged' | 'projectsCreated' | 'projectsUpdated' | 'productsCreated' | 'productsUpdated' | 'possibleDuplicates', number>> & { finished?: boolean } | null;
}
interface Status { configured: boolean; imported: { customers: number; projects: number; products: number }; lastRun: SyncRun | null; recentRuns: SyncRun[]; cutOver: { at: string; by: string | null } | null }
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

export function DToolsPage() {
  const level = useCrmLevel();
  const qc = useQueryClient();
  const { toast } = useToast();
  const { data: s } = useQuery<Status>({ queryKey: ['/api/crm/dtools/status'], enabled: canManage(level), refetchInterval: (q) => (q.state.data?.lastRun?.status === 'running' ? 5000 : false) });
  const [test, setTest] = useState<{ ok: boolean; totals?: Record<string, number>; status?: number; error?: string } | null>(null);
  const refresh = () => qc.invalidateQueries({ predicate: (q) => String(q.queryKey[0]).startsWith('/api/crm') });
  const testConn = useMutation({ mutationFn: () => post<NonNullable<typeof test>>('/api/crm/dtools/test'), onSuccess: setTest, onError: (err) => setTest({ ok: false, error: errorText(err) }) });
  const sync = useMutation({
    mutationFn: () => post<{ counts: NonNullable<SyncRun['counts']> }>('/api/crm/dtools/sync'),
    onSuccess: (r) => { toast({ title: r.counts.finished ? 'D-Tools import finished' : 'Part done', description: r.counts.finished ? undefined : 'It continues on the next run (hourly), or press Import again.' }); refresh(); },
    onError: (err) => { toast({ title: 'Import stopped', description: errorText(err), variant: 'destructive' }); refresh(); },
  });

  if (!canManage(level)) return <NotFoundPage />;
  const last = s?.lastRun;
  return (
    <>
    <CrmNav top />
    <div className="mx-auto max-w-6xl">
      <PageHeader title="D-Tools and review" description="ProTech OS only reads from D-Tools. Nothing is ever changed there." />
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        <Card className="lg:col-span-1">
          <CardHeader className="pb-3">
            <CardTitle className="flex items-center gap-2 text-base"><PlugZap className="size-4" /> Connection</CardTitle>
            <CardDescription>Checks hourly for new and changed customers, projects and products.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-3 text-sm">
            {s && !s.configured && (
              <p className="flex gap-2 text-destructive" data-testid="text-dtools-not-configured"><CircleAlert className="size-4 shrink-0" /> Not set up. DTOOLS_API_KEY and DTOOLS_BASIC_AUTH need adding in Vercel.</p>
            )}
            {s?.configured && <p className="flex gap-2"><CheckCircle2 className="size-4 shrink-0 text-primary" /> Keys are set.</p>}
            {s?.cutOver && (
              <p className="flex gap-2" data-testid="text-dtools-cut-over">
                <CircleAlert className="size-4 shrink-0" /> D-Tools was cut over {dateTime(s.cutOver.at)}{s.cutOver.by ? ` by ${s.cutOver.by}` : ''}: the hourly import is off and ProTech OS is the master. <Link href="/admin/data-move/dtools" className="underline">D-Tools move-out</Link>
              </p>
            )}
            <div className="flex flex-wrap gap-2">
              <Button variant="outline" size="sm" disabled={!s?.configured || testConn.isPending} onClick={() => testConn.mutate()} data-testid="button-dtools-test">Test connection</Button>
              <Button size="sm" disabled={!s?.configured || !!s?.cutOver || sync.isPending || last?.status === 'running'} onClick={() => sync.mutate()} data-testid="button-dtools-sync">
                <RefreshCw className={sync.isPending ? 'animate-spin' : undefined} /> {sync.isPending ? 'Importing…' : 'Import now'}
              </Button>
            </div>
            {test && (
              <p className={test.ok ? 'text-sm' : 'text-sm text-destructive'} data-testid="text-dtools-test">
                {test.ok ? `Connected. D-Tools has ${test.totals?.customers} customers, ${test.totals?.projects} projects and ${test.totals?.products} products.` : `Not connected${test.status ? ` (${test.status})` : ''}: ${test.error}`}
              </p>
            )}
            <dl className="grid grid-cols-3 gap-2 border-t pt-3 text-center">
              {(['customers', 'projects', 'products'] as const).map((k) => (
                <div key={k}><dt className="text-xs capitalize text-muted-foreground">{k}</dt><dd className="text-lg font-semibold" data-testid={`text-imported-${k}`}>{s?.imported[k] ?? '—'}</dd></div>
              ))}
            </dl>
          </CardContent>
        </Card>
        <Card className="lg:col-span-2">
          <CardHeader className="pb-3"><CardTitle className="text-base">Recent imports</CardTitle></CardHeader>
          <CardContent className="p-0">
            <Table>
              <TableHeader>
                <TableRow><TableHead>Started</TableHead><TableHead>Result</TableHead><TableHead className="hidden sm:table-cell">Changes</TableHead></TableRow>
              </TableHeader>
              <TableBody>
                {(s?.recentRuns ?? []).map((r) => (
                  <TableRow key={r.id}>
                    <TableCell className="text-sm">{dateTime(r.startedAt)}<div className="text-xs text-muted-foreground">{r.trigger === 'manual' ? 'By hand' : 'Hourly'}</div></TableCell>
                    <TableCell className="text-sm">
                      {r.status === 'running' ? <Badge variant="outline">Running</Badge> : r.status === 'error' ? <Badge variant="destructive">Failed</Badge> : r.counts?.finished === false ? <Badge variant="outline">Part done</Badge> : <Badge>Done</Badge>}
                      {r.error && <div className={`mt-1 max-w-xs break-words text-xs ${r.status === 'error' ? 'text-destructive' : 'text-muted-foreground'}`}>{r.error}</div>}
                    </TableCell>
                    <TableCell className="hidden text-xs text-muted-foreground sm:table-cell">
                      {r.counts ? `${r.counts.customersCreated ?? 0} new, ${r.counts.customersUpdated ?? 0} changed customers · ${(r.counts.projectsCreated ?? 0) + (r.counts.projectsUpdated ?? 0)} projects · ${(r.counts.productsCreated ?? 0) + (r.counts.productsUpdated ?? 0)} products` : '—'}
                    </TableCell>
                  </TableRow>
                ))}
                {s && s.recentRuns.length === 0 && <TableRow><TableCell colSpan={3} className="py-8 text-center text-sm text-muted-foreground">No imports yet.</TableCell></TableRow>}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      </div>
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
  const { data } = useQuery<ReviewList>({ queryKey: [key] });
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

  return (
    <section className="mt-6">
      <div className="mb-3 flex flex-wrap items-end justify-between gap-2">
        <div>
          <h2 className="text-lg font-semibold">Review list</h2>
          <p className="text-sm text-muted-foreground">Matches the system would not guess. Nothing is merged, removed or attached until you choose. D-Tools itself is never changed.</p>
        </div>
        <Select value={status} onValueChange={(v) => setStatus(v as typeof status)}>
          <SelectTrigger className="w-44" aria-label="Show"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="pending">To review ({data?.counts.pending ?? 0})</SelectItem>
            <SelectItem value="resolved">Resolved ({data?.counts.resolved ?? 0})</SelectItem>
            <SelectItem value="dismissed">Dismissed ({data?.counts.dismissed ?? 0})</SelectItem>
          </SelectContent>
        </Select>
      </div>
      <Card>
        <CardContent className="divide-y p-0">
          {items.length === 0 && <p className="py-10 text-center text-sm text-muted-foreground" data-testid="text-no-reviews">Nothing here.</p>}
          {items.map((r) => {
            const isImport = r.source.startsWith('import:');
            const ids = [...(r.details?.customerIds ?? []), ...(r.details?.candidateIds ?? [])];
            const events = r.payload?.events ?? [];
            const choice = picked[r.id] ?? '';
            return (
              <div key={r.id} className="space-y-2 px-4 py-3 text-sm" data-testid={`row-review-${r.id}`}>
                <div className="flex flex-wrap items-center gap-2">
                  <Badge variant="outline">{REASONS[r.reason] ?? r.reason}</Badge>
                  <span className="text-xs text-muted-foreground">{isImport ? (r.source === 'import:notion-kb' ? 'From the Notion Clients Knowledge Base' : `From ${r.source.slice(7)}`) : 'D-Tools'} · {dateTime(r.createdAt)}</span>
                </div>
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
                            {' '}{[c?.number, c?.email, c?.phone, c ? `${c.projects} ${c.projects === 1 ? 'project' : 'projects'}` : null].filter(Boolean).join(' · ')}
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
                  <div className="flex flex-wrap items-center gap-2">
                    <ReviewCustomerPicker value={choice} options={ids.map((id) => ({ id, name: nameOf(id) }))} onChange={(v) => setPicked({ ...picked, [r.id]: v })} />
                    <Button size="sm" disabled={!choice} onClick={() => act.mutate({ id: r.id, action: 'resolve', body: { customerId: choice } })} data-testid={`button-attach-${r.id}`}>Add to this customer</Button>
                    <Button size="sm" variant="ghost" onClick={() => act.mutate({ id: r.id, action: 'dismiss' })} data-testid={`button-dismiss-${r.id}`}>Not a customer, skip it</Button>
                  </div>
                )}
                {status === 'pending' && !isImport && (
                  <div className="flex flex-wrap items-center gap-2">
                    <Select value={choice} onValueChange={(v) => setPicked({ ...picked, [r.id]: v })}>
                      <SelectTrigger className="h-8 w-60" aria-label="Which record" data-testid={`select-record-${r.id}`}><SelectValue placeholder="Pick a record" /></SelectTrigger>
                      <SelectContent>{ids.map((id) => <SelectItem key={id} value={id}>{nameOf(id)}</SelectItem>)}</SelectContent>
                    </Select>
                    <Button size="sm" disabled={!choice} onClick={() => act.mutate({ id: r.id, action: 'resolve', body: { outcome: 'same_person', keepCustomerId: choice } })} data-testid={`button-same-${r.id}`}>Same person, keep this one</Button>
                    <Button size="sm" variant="outline" disabled={!choice} onClick={() => act.mutate({ id: r.id, action: 'resolve', body: { outcome: 'removed', removeCustomerIds: [choice] } })} data-testid={`button-remove-${r.id}`}>Remove this one</Button>
                    <Button size="sm" variant="ghost" onClick={() => act.mutate({ id: r.id, action: 'resolve', body: { outcome: 'different' } })} data-testid={`button-different-${r.id}`}>Different people</Button>
                  </div>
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
    <div className="flex flex-wrap gap-2">
      <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search customers" aria-label="Search customers" className="h-8 w-44 rounded-md border bg-background px-2 text-sm" />
      <Select value={value} onValueChange={onChange}>
        <SelectTrigger className="h-8 w-56" aria-label="Customer"><SelectValue placeholder="Pick the customer" /></SelectTrigger>
        <SelectContent>{all.map((o) => <SelectItem key={o.id} value={o.id}>{o.name}</SelectItem>)}</SelectContent>
      </Select>
    </div>
  );
}
