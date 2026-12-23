// The approvals inbox (plan 5.2, TOD-010..TOD-016): every decision, approval and action item waiting for Ben, in
// plain language, grouped by client, answered in one tap. Settled items are listed under "Answered" and never
// come back. Mission Control's TV shows the same questions.
import { LoadError } from '@/components/load-error';
import { useEffect, useState } from 'react';
import { Link } from 'wouter';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, ExternalLink, HelpCircle, Send, X } from 'lucide-react';
import { StatusBadge } from '@/components/ds';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { ModuleTabs, PageHeader } from '@/components/page-chrome';
import { useToast } from '@/hooks/use-toast';
import { useAuth } from '@/hooks/use-auth';
import { useMeta as usePurchasingMeta, ownerSetupMessage, type Meta } from './purchasing/common';
import { ApiError, post } from '@/lib/api';
import { cn } from '@/lib/utils';
import type { InboxItemView, InboxList } from '@shared/inbox';

const ago = (iso: string) => {
  const mins = Math.round((Date.now() - Date.parse(iso)) / 60_000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins} min ago`;
  const hours = Math.round(mins / 60);
  if (hours < 24) return `${hours} h ago`;
  const days = Math.round(hours / 24);
  return days === 1 ? 'yesterday' : `${days} days ago`;
};

function InboxTabs() {
  return (
    <ModuleTabs
      label="Inbox"
      bleed
      tabs={[
        { href: '/inbox', label: 'Waiting', active: 'exact', testId: 'tab-inbox-open' },
        { href: '/inbox/answered', label: 'Answered', testId: 'tab-inbox-answered' },
      ]}
    />
  );
}

export function InboxPage({ settled = false }: { settled?: boolean }) {
  const { user } = useAuth();
  const canAnswer = ['edit', 'manage'].includes(user?.access.missioncontrol ?? 'none');
  const url = settled ? '/api/inbox?status=settled' : '/api/inbox';
  const { data, isLoading, error, refetch } = useQuery<InboxList>({ queryKey: [url], refetchInterval: 30_000 });
  const hasPurchases = !!user?.isAdmin && !settled && !!data?.items.some(i => i.type === 'purchase_approval');
  const purchaseOwner = usePurchasingMeta(hasPurchases).data?.purchaseOwner;
  const focus = new URLSearchParams(window.location.search).get('item');

  useEffect(() => {
    if (!focus || !data) return;
    document.querySelector(`[data-testid="inbox-item-${focus}"]`)?.scrollIntoView({ block: 'center' });
  }, [focus, data]);

  return (
    <>
      <InboxTabs />
      <div className="mx-auto max-w-3xl">
        <PageHeader
          title="Inbox"
          description={settled ? 'Decisions already made. They never come back.' : 'Decisions and approvals waiting for you, grouped by client.'}
          className="mb-4"
          actions={!settled && data && data.open > 0 && !error ? <StatusBadge tone={data.open ? 'warn' : 'neutral'} testId="text-inbox-open-count">{data.open} waiting</StatusBadge> : null}
        />
        {error ? <LoadError label="the inbox" error={error} retry={() => void refetch()} /> : isLoading ? (
          <div className="space-y-3">{[0, 1].map((i) => <Skeleton key={i} className="h-28 rounded-xl" />)}</div>
        ) : !data?.items.length ? (
          <p className="rounded-xl border border-line bg-surface px-4 py-6 text-center text-small text-ink-muted" data-testid="text-inbox-empty">
            {settled ? 'Nothing answered yet.' : 'Nothing is waiting for you. New questions and approvals show up here.'}
          </p>
        ) : (
          <div className="space-y-5">
            {data.groups.map((g) => (
              <section key={g.group} aria-label={g.group}>
                <h2 className="px-1 pb-1.5 text-small font-semibold text-ink-muted" data-testid={`text-inbox-group-${g.group}`}>{g.group}</h2>
                <div data-glass-off="" className="divide-y divide-line overflow-hidden rounded-xl border border-line bg-surface">
                  {g.items.map((item) => <InboxCard key={item.id} item={item} canAnswer={canAnswer && !settled} purchaseOwner={purchaseOwner} focused={item.id === focus} />)}
                </div>
              </section>
            ))}
          </div>
        )}
      </div>
    </>
  );
}

function InboxCard({ item, canAnswer, purchaseOwner, focused }: {
  item: InboxItemView; canAnswer: boolean; purchaseOwner?: Meta['purchaseOwner']; focused: boolean;
}) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [own, setOwn] = useState('');
  const [more, setMore] = useState(false);
  const answer = useMutation({
    mutationFn: (body: { answer?: string; outcome?: string }) => post<{ already: boolean; item: InboxItemView }>(`/api/inbox/${item.id}/answer`, body),
    onSuccess: async (res) => {
      toast({ title: res.already ? 'Already answered' : res.item.status === 'answered' ? 'Answered' : res.item.statusLabel, description: res.item.title });
      await Promise.all([
        qc.invalidateQueries({ queryKey: ['/api/inbox'] }),
        qc.invalidateQueries({ queryKey: ['/api/inbox?status=settled'] }),
        qc.invalidateQueries({ queryKey: ['/api/inbox/count'] }),
        qc.invalidateQueries({ queryKey: ['/api/today'] }),
      ]);
    },
    onError: (err) => toast({ title: 'Not saved', description: err instanceof ApiError ? err.message : 'Please try again.', variant: 'destructive' }),
  });
  const approval = item.needsPerson;
  const long = (item.body?.length ?? 0) > 280;
  const open = item.status === 'open';

  return (
    <div className={cn('space-y-2.5 px-4 py-3', focused && 'bg-brand-soft/40')} data-testid={`inbox-item-${item.id}`}>
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[12px] leading-4 text-ink-muted">
          <StatusBadge tone={approval && open ? 'warn' : 'neutral'} dot={false}>{item.typeLabel}</StatusBadge>
          {item.job && <Link href={`/projects/${item.job.id}`} className="inline-flex min-h-8 items-center font-medium text-ink underline-offset-2 hover:underline">{item.job.name}</Link>}
          <span>{item.createdBy ? `From ${item.createdBy}` : null}{item.createdBy ? ' · ' : ''}{ago(item.createdAt)}</span>
          {!open && <StatusBadge tone={item.status === 'answered' || item.statusLabel === 'Approved' ? 'ok' : 'neutral'} dot={false} testId={`status-inbox-${item.id}`}>{item.statusLabel}</StatusBadge>}
        </div>
        <div>
          <p className="break-words text-[15px] font-semibold leading-[21px] text-ink" data-testid={`text-inbox-title-${item.id}`}>{item.title}</p>
          {item.body && (
            <>
              <p className={cn('mt-0.5 whitespace-pre-line text-small text-ink-muted', long && !more && 'line-clamp-4')}>{item.body}</p>
              {long && <button className="inline-flex min-h-8 items-center text-[12px] font-medium text-brand" onClick={() => setMore(!more)}>{more ? 'Less' : 'More'}</button>}
            </>
          )}
          {item.evidenceUrl && (
            /^https:\/\//i.test(item.evidenceUrl)
              ? <a href={item.evidenceUrl} target="_blank" rel="noreferrer" className="inline-flex min-h-8 items-center gap-1 text-[12px] font-medium text-brand" data-testid={`link-inbox-why-${item.id}`}><HelpCircle className="size-3.5" /> Why? <ExternalLink className="size-3" /></a>
              : <Link href={item.evidenceUrl} className="inline-flex min-h-8 items-center gap-1 text-[12px] font-medium text-brand" data-testid={`link-inbox-why-${item.id}`}><HelpCircle className="size-3.5" /> Why?</Link>
          )}
        </div>

        {!open ? (
          <p className="text-sm" data-testid={`text-inbox-answer-${item.id}`}>
            <span className="font-medium">{item.answer}</span>
            <span className="block text-sm text-muted-foreground">{item.answeredBy ?? ''}{item.answeredAt ? ` · ${ago(item.answeredAt)}` : ''}</span>
          </p>
        ) : item.type === 'purchase_approval' && purchaseOwner !== 'owner' ? (
          <p className="text-sm text-muted-foreground">{purchaseOwner === 'unavailable' ? ownerSetupMessage : 'Waiting for Ben.'}</p>
        ) : canAnswer ? (
          approval && item.type === 'parking_ticket' ? (
            // A parking ticket (docs/features/parking-tickets.md): pay it, dispute it, or don't pay it.
            <div className="flex flex-wrap gap-2">
              <Button size="sm" onClick={() => answer.mutate({ answer: 'Approve', outcome: 'approved' })} disabled={answer.isPending} data-testid={`button-approve-${item.id}`}><Check /> Approve</Button>
              <Button size="sm" variant="outline" onClick={() => answer.mutate({ answer: 'Dispute', outcome: 'declined' })} disabled={answer.isPending} data-testid={`button-dispute-${item.id}`}>Dispute</Button>
              <Button size="sm" variant="outline" onClick={() => answer.mutate({ answer: "Don't pay", outcome: 'declined' })} disabled={answer.isPending} data-testid={`button-decline-${item.id}`}><X /> Don’t pay</Button>
            </div>
          ) : approval ? (
            <div className="flex flex-wrap gap-2">
              <Button size="sm" onClick={() => answer.mutate({ outcome: 'approved' })} disabled={answer.isPending} data-testid={`button-approve-${item.id}`}><Check /> Approve</Button>
              <Button size="sm" variant="outline" onClick={() => answer.mutate({ outcome: 'declined' })} disabled={answer.isPending} data-testid={`button-decline-${item.id}`}><X /> Decline</Button>
              {item.type === 'payment_run' && item.options.includes('Paid') && (
                <Button size="sm" variant="outline" onClick={() => answer.mutate({ outcome: 'paid' })} disabled={answer.isPending} data-testid={`button-paid-${item.id}`}>Mark paid</Button>
              )}
            </div>
          ) : (
            <div className="space-y-2">
              {item.options.length > 0 && (
                <div className="flex flex-wrap gap-2">
                  <p role="status" className="w-full text-xs text-muted-foreground">
                    {answer.isPending ? 'Sending ' + (answer.variables?.answer ?? 'answer') + '…' : 'Tap an option to send your answer.'}
                  </p>
                  {item.options.map((o, i) => (
                    <Button key={o} size="sm" variant={answer.isPending && answer.variables?.answer === o ? 'default' : 'outline'} className="h-auto min-h-10 whitespace-normal text-left" onClick={() => answer.mutate({ answer: o })} disabled={answer.isPending} data-testid={`button-answer-${item.id}-${i}`}>
                      {o}
                    </Button>
                  ))}
                </div>
              )}
              <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); if (own.trim()) answer.mutate({ answer: own.trim() }); }}>
                <Input value={own} onChange={(e) => setOwn(e.target.value)} placeholder="Or type your own answer" aria-label="Your answer" className="h-9" data-testid={`input-answer-${item.id}`} />
                <Button type="submit" size="sm" variant="outline" disabled={!own.trim() || answer.isPending} aria-label="Send answer" data-testid={`button-send-${item.id}`}><Send /></Button>
              </form>
            </div>
          )
        ) : null}
    </div>
  );
}
