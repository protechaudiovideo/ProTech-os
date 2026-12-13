// The approvals inbox (plan 5.2, TOD-010..TOD-016): every decision, approval and action item waiting for Ben, in
// plain language, grouped by client, answered in one tap. Settled items are listed under "Answered" and never
// come back. Mission Control's TV shows the same questions.
import { useEffect, useState } from 'react';
import { Link } from 'wouter';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, ExternalLink, HelpCircle, Send, X } from 'lucide-react';
import { Card, CardContent } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { ModuleTabs, PageHeader } from '@/components/page-chrome';
import { useToast } from '@/hooks/use-toast';
import { useAuth } from '@/hooks/use-auth';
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
  const { data, isLoading } = useQuery<InboxList>({ queryKey: [url], refetchInterval: 30_000 });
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
          actions={!settled && data ? <Badge variant="secondary" data-testid="text-inbox-open-count">{data.open} waiting</Badge> : null}
        />
        {isLoading ? (
          <div className="space-y-3">{[0, 1].map((i) => <Skeleton key={i} className="h-28" />)}</div>
        ) : !data?.items.length ? (
          <Card>
            <CardContent className="py-10 text-center text-sm text-muted-foreground" data-testid="text-inbox-empty">
              {settled ? 'Nothing answered yet.' : 'Nothing is waiting for you. New questions and approvals show up here.'}
            </CardContent>
          </Card>
        ) : (
          <div className="space-y-6">
            {data.groups.map((g) => (
              <section key={g.group} aria-label={g.group}>
                <h2 className="mb-2 font-heading text-sm font-semibold text-muted-foreground" data-testid={`text-inbox-group-${g.group}`}>{g.group}</h2>
                <div className="space-y-3">
                  {g.items.map((item) => <InboxCard key={item.id} item={item} canAnswer={canAnswer && !settled} focused={item.id === focus} />)}
                </div>
              </section>
            ))}
          </div>
        )}
      </div>
    </>
  );
}

function InboxCard({ item, canAnswer, focused }: { item: InboxItemView; canAnswer: boolean; focused: boolean }) {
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
    <Card className={cn('overflow-hidden', approval && open && 'border-l-4 border-l-amber-500', focused && 'ring-2 ring-primary')} data-testid={`inbox-item-${item.id}`}>
      <CardContent className="space-y-3 p-4">
        <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          <Badge variant={approval ? 'default' : 'secondary'}>{item.typeLabel}</Badge>
          {item.job && <Link href={`/projects/${item.job.id}`} className="font-medium text-foreground underline-offset-2 hover:underline">{item.job.name}</Link>}
          <span>{item.createdBy ? `From ${item.createdBy}` : null}{item.createdBy ? ' · ' : ''}{ago(item.createdAt)}</span>
          {!open && <Badge variant="outline" data-testid={`status-inbox-${item.id}`}>{item.statusLabel}</Badge>}
        </div>
        <div>
          <p className="font-medium leading-snug" data-testid={`text-inbox-title-${item.id}`}>{item.title}</p>
          {item.body && (
            <>
              <p className={cn('mt-1 whitespace-pre-line text-sm text-muted-foreground', long && !more && 'line-clamp-4')}>{item.body}</p>
              {long && <button className="mt-1 text-xs font-medium text-primary" onClick={() => setMore(!more)}>{more ? 'Less' : 'More'}</button>}
            </>
          )}
          {item.evidenceUrl && (
            /^https:\/\//i.test(item.evidenceUrl)
              ? <a href={item.evidenceUrl} target="_blank" rel="noreferrer" className="mt-2 inline-flex items-center gap-1 text-xs font-medium text-primary" data-testid={`link-inbox-why-${item.id}`}><HelpCircle className="size-3.5" /> Why? <ExternalLink className="size-3" /></a>
              : <Link href={item.evidenceUrl} className="mt-2 inline-flex items-center gap-1 text-xs font-medium text-primary" data-testid={`link-inbox-why-${item.id}`}><HelpCircle className="size-3.5" /> Why?</Link>
          )}
        </div>

        {!open ? (
          <p className="text-sm" data-testid={`text-inbox-answer-${item.id}`}>
            <span className="font-medium">{item.answer}</span>
            <span className="text-muted-foreground">{item.answeredBy ? ` · ${item.answeredBy}` : ''}{item.answeredAt ? ` · ${ago(item.answeredAt)}` : ''}</span>
          </p>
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
                  {item.options.map((o, i) => (
                    <Button key={o} size="sm" variant={i === 0 ? 'default' : 'outline'} className="h-auto min-h-9 whitespace-normal text-left" onClick={() => answer.mutate({ answer: o })} disabled={answer.isPending} data-testid={`button-answer-${item.id}-${i}`}>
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
      </CardContent>
    </Card>
  );
}
