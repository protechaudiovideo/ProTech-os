// Keep meeting reviews separate from actual approvals. Reading a quote and marking a review never send it.
import { peerLabel, peerRow } from '@/components/ui/peer-row';
import { LoadError } from '@/components/load-error';
import { useEffect, useState } from 'react';
import { Link, useSearch } from 'wouter';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, ExternalLink, HelpCircle, X } from 'lucide-react';
import { StatusBadge } from '@/components/ds';
import { Button } from '@/components/ui/button';
import { ReplyField } from '@/components/ui/reply-field';
import { Skeleton } from '@/components/ui/skeleton';
import { ModuleTabs, PageHeader } from '@/components/page-chrome';
import { useToast } from '@/hooks/use-toast';
import { useAuth } from '@/hooks/use-auth';
import { useMeta as usePurchasingMeta, ownerSetupMessage, type Meta } from './purchasing/common';
import { ApiError, post } from '@/lib/api';
import { cn } from '@/lib/utils';
import type { InboxItemView, InboxList } from '@shared/inbox';
import { answerReceipt, staleQuestionToast } from './missioncontrol/lib/answer-receipt';

const followUpName = { register: 'Notion', project: 'project', linear: 'Linear', board: 'private board' };

function receiptFor(item: InboxItemView) {
  if (item.source === 'owner-register' && item.status === 'answered' && item.ownerFollowUp) {
    return item.ownerFollowUp.length
      ? 'Check ' + item.ownerFollowUp.map(step => followUpName[step]).join(' · ')
      : 'All records reported updated';
  }
  return item.source === 'missioncontrol' && item.type === 'decision' && item.status === 'answered' && item.delivery
    ? answerReceipt[item.delivery] : undefined;
}

const ago = (iso: string) => {
  const mins = Math.round((Date.now() - Date.parse(iso)) / 60_000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins} min ago`;
  const hours = Math.round(mins / 60);
  if (hours < 24) return `${hours} h ago`;
  const days = Math.round(hours / 24);
  return days === 1 ? 'yesterday' : `${days} days ago`;
};

// Only the trailing source on an engineering finding is actionable. Meeting
// notes, questions, and other URLs remain plain text.
function MeetingAction({ line }: { line: string }) {
  const source = line.startsWith('Engineering · ') && / (https:\/\/[^\s\\]+)$/.exec(line)?.[1];
  if (!source) return line;
  let url: URL;
  try {
    url = new URL(source);
  } catch {
    return line;
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.port) return line;
  return <>
    {line.slice(0, -source.length)}
    <a href={url.href} target="_blank" rel="noopener noreferrer" aria-label={`Source · ${url.hostname}`}
      className="font-medium text-brand hover:underline">
      {url.hostname}<ExternalLink aria-hidden className="ml-1 inline size-3.5 align-text-bottom" />
    </a>
  </>;
}

const lanes = {
  decision: { url: '/api/inbox', description: 'Decisions and approvals that need your attention.', empty: 'You’re caught up. New decisions and approvals will appear here.' },
  waiting: { url: '/api/inbox?lane=waiting', description: 'Replies and decisions expected from others.', empty: 'No outstanding replies from meetings.' },
  activity: { url: '/api/inbox?lane=activity', description: 'Automatic updates and previous decisions.', empty: 'Completed reviews and automatic updates will appear here.' },
};

function InboxTabs({ lane }: { lane: keyof typeof lanes }) {
  return (
    <ModuleTabs
      label="Inbox"
      bleed
      tabs={[
        { href: '/inbox', label: 'Decisions', active: lane === 'decision', testId: 'tab-inbox-open' },
        { href: '/inbox?lane=waiting', label: 'Waiting', active: lane === 'waiting', testId: 'tab-inbox-waiting' },
        { href: '/inbox/answered', label: 'Activity', active: lane === 'activity', testId: 'tab-inbox-answered' },
      ]}
    />
  );
}

export function InboxPage({ settled = false }: { settled?: boolean }) {
  const { user } = useAuth();
  const canAnswer = ['edit', 'manage'].includes(user?.access.missioncontrol ?? 'none');
  const params = new URLSearchParams(useSearch());
  const lane = settled ? 'activity' : params.get('lane') === 'waiting' ? 'waiting' : 'decision';
  const { url, description, empty } = lanes[lane];
  const { data, isLoading, error, refetch } = useQuery<InboxList>({ queryKey: [url], refetchInterval: 30_000 });
  const hasPurchases = !!user?.isAdmin && lane === 'decision' && !!data?.items.some(i => i.type === 'purchase_approval');
  const purchaseOwner = usePurchasingMeta(hasPurchases).data?.purchaseOwner;
  const focus = params.get('item');

  useEffect(() => {
    if (!focus || !data) return;
    document.querySelector(`[data-testid="inbox-item-${CSS.escape(focus)}"]`)?.scrollIntoView({ block: 'center' });
  }, [focus, data]);

  return (
    <>
      <InboxTabs lane={lane} />
      <div className="mx-auto max-w-3xl">
        <PageHeader
          title={lane === 'decision' ? 'Inbox' : lane === 'waiting' ? 'Waiting' : 'Activity'}
          description={description}
          className="mb-4"
          actions={lane === 'decision' && data && data.open > 0 && !error ? <StatusBadge tone="warn" testId="text-inbox-open-count">{data.open} open</StatusBadge> : null}
        />
        {error ? <LoadError label="the inbox" error={error} retry={() => void refetch()} /> : isLoading ? (
          <div className="space-y-3">{[0, 1].map((i) => <Skeleton key={i} className="h-28 rounded-xl" />)}</div>
        ) : !data?.items.length ? (
          <p className="rounded-xl border border-line bg-surface px-4 py-6 text-center text-small text-ink-muted" data-testid="text-inbox-empty">
            {empty}
          </p>
        ) : (
          <div className="space-y-5">
            {data.groups.map((g) => (
              <section key={g.group} aria-label={g.group}>
                <h2 className="px-1 pb-1.5 text-small font-semibold text-ink-muted" data-testid={`text-inbox-group-${g.group}`}>{g.group}</h2>
                <div data-glass-off="" className="divide-y divide-line overflow-hidden rounded-xl border border-line bg-surface">
                  {g.items.map((item) => (
                    <InboxCard key={JSON.stringify([item.id, item.questionVersion])} item={item} purchaseOwner={purchaseOwner} focused={item.id === focus}
                      canAnswer={canAnswer && lane === 'decision' && (!item.meeting || !!user?.isAdmin)}
                      canSeeQuote={(user?.access.proposals ?? 'none') !== 'none'} />
                  ))}
                </div>
              </section>
            ))}
          </div>
        )}
      </div>
    </>
  );
}

function InboxCard({ item, canAnswer, canSeeQuote, purchaseOwner, focused }: {
  item: InboxItemView; canAnswer: boolean; canSeeQuote: boolean; purchaseOwner?: Meta['purchaseOwner']; focused: boolean;
}) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [own, setOwn] = useState('');
  const [more, setMore] = useState(false);
  const answer = useMutation({
    mutationFn: (body: { answer?: string; outcome?: string }) => post<{ already: boolean; item: InboxItemView }>(
      `/api/inbox/${item.id}/answer`, { ...body, questionVersion: item.questionVersion },
    ),
    onSuccess: async (res) => {
      const receipt = receiptFor(res.item);
      toast({
        title: res.already ? 'Already answered' : receipt ? 'Answer saved' : item.meeting ? 'Marked reviewed' : res.item.status === 'answered' ? 'Answered' : res.item.statusLabel,
        description: receipt ?? res.item.title,
      });
      await Promise.all([
        qc.invalidateQueries({ queryKey: ['/api/inbox'] }),
        qc.invalidateQueries({ queryKey: [lanes.activity.url] }),
        qc.invalidateQueries({ queryKey: [lanes.waiting.url] }),
        qc.invalidateQueries({ queryKey: ['/api/inbox/count'] }),
        qc.invalidateQueries({ queryKey: ['/api/today'] }),
      ]);
    },
    onError: async (err) => {
      if (err instanceof ApiError && err.status === 409 && err.code === 'stale_question') {
        setOwn('');
        toast(staleQuestionToast);
        await qc.invalidateQueries({ queryKey: ['/api/inbox'] });
        return;
      }
      if ((item.source === 'missioncontrol' || item.source === 'owner-register') && item.type === 'decision' && (!(err instanceof ApiError) || err.status >= 500 || err.status === 409)) {
        toast({ title: 'Answer unconfirmed', description: 'Check Inbox activity for your answer.', variant: 'destructive' });
        void qc.invalidateQueries({ queryKey: ['/api/inbox'] });
        void qc.invalidateQueries({ queryKey: [lanes.activity.url] });
        return;
      }
      toast({ title: 'Not saved', description: err instanceof ApiError ? err.message : 'Please try again.', variant: 'destructive' });
    },
  });
  const receipt = receiptFor(item);
  const approval = item.needsPerson;
  const approvalChoices = item.type === 'parking_ticket' || (item.type === 'payment_run' && item.options.includes('Paid'))
    ? cn(peerRow('columns'), 'grid-cols-2 @3xs:grid-cols-3')
    : peerRow('fit');
  const bodyId = 'inbox-body-' + item.id;
  const long = (item.body?.length ?? 0) > 280;
  const open = item.status === 'open';

  if (item.meeting) {
    const { lane, path } = item.meeting;
    const pending = new Set(lane === 'decision' && open ? item.meeting.review : []);
    const actions = Array.from(new Set([...pending, ...item.meeting.actions])).filter(action => action !== item.title);
    const review = lane === 'decision' && open && canAnswer;
    const quote = canSeeQuote && path && /^\/proposals\/quotes\/[A-Za-z0-9_-]+(?:\/preview)?$/.test(path) ? path : null;
    const evidence = item.evidenceUrl && /^https:\/\//i.test(item.evidenceUrl) ? item.evidenceUrl : null;
    return (
      <article className={cn('space-y-1.5 px-4 py-3 [overflow-wrap:anywhere]', focused && 'bg-brand-soft/40')} data-testid={`inbox-item-${item.id}`}>
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-small text-ink-muted">
          <StatusBadge tone={lane === 'waiting' ? 'warn' : 'neutral'} dot={false}>
            {lane === 'waiting' ? 'Waiting' : lane === 'activity' ? 'Meeting update' : 'Meeting review'}
          </StatusBadge>
          <span>{ago(lane === 'activity' && item.answeredAt ? item.answeredAt : item.createdAt)}</span>
          {evidence && <a href={evidence} target="_blank" rel="noreferrer" className="ml-auto inline-flex items-center gap-1 font-medium text-brand hover:underline" data-testid={`link-inbox-why-${item.id}`}>View meeting <ExternalLink className="size-3.5" /></a>}
        </div>
        <h3 className="text-body-strong text-ink" data-testid={`text-inbox-title-${item.id}`}>{item.title}</h3>
        {item.body && <p className="whitespace-pre-line text-small text-ink-muted">{item.body}</p>}
        {actions.length > 0 && (
          <ul className="list-disc space-y-0.5 pl-4 text-small text-ink marker:text-ink-muted">
            {(more ? actions : actions.slice(0, 3)).map(line => (
              <li key={line}>
                {pending.has(line) ? <><span className="font-medium text-warn">Needs review</span> · {line}</> : <MeetingAction line={line} />}
              </li>
            ))}
          </ul>
        )}
        {actions.length > 3 && (
          <Button variant="link" size="sm" inset="flush" aria-expanded={more} onClick={() => setMore(!more)}>
            {more ? 'Show less' : `Show ${actions.length - 3} more`}
          </Button>
        )}
        {lane === 'activity' && item.answer && <p className="text-small text-ink-muted">{item.answer}{item.answeredBy && ` · ${item.answeredBy}`}</p>}
        {(quote || review) && (
          <div className="flex flex-wrap items-center gap-2 pt-1">
            {quote && <Button asChild size="sm" variant="secondary"><Link href={quote}>{lane === 'decision' ? 'Review proposal' : 'View proposal'}</Link></Button>}
            {review && <Button size="sm" variant="outline" disabled={answer.isPending} onClick={() => answer.mutate({ answer: 'Reviewed' })}>
              <Check /> Mark reviewed
            </Button>}
          </div>
        )}
        {review && <p className="text-small text-ink-muted">Marking reviewed only closes this item.</p>}
      </article>
    );
  }

  return (
    <div className={cn('@container space-y-2.5 px-4 py-3 [overflow-wrap:anywhere]', focused && 'bg-brand-soft/40')} data-testid={`inbox-item-${item.id}`}>
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[12px] leading-4 text-ink-muted">
          <StatusBadge tone={approval && open ? 'warn' : 'neutral'} dot={false}>{item.typeLabel}</StatusBadge>
          {item.job && <Link href={`/projects/${item.job.id}`} className="inline-flex min-h-8 items-center font-medium text-ink underline-offset-2 hover:underline">{item.job.name}</Link>}
          <span>{item.createdBy ? `From ${item.createdBy}` : null}{item.createdBy ? ' · ' : ''}{ago(item.createdAt)}</span>
          {!open && <StatusBadge tone={receipt ? 'neutral' : item.status === 'answered' || item.statusLabel === 'Approved' ? 'ok' : 'neutral'} dot={false} testId={`status-inbox-${item.id}`}>{item.statusLabel}</StatusBadge>}
        </div>
        <div>
          <p className="break-words text-[15px] font-semibold leading-[21px] text-ink" data-testid={`text-inbox-title-${item.id}`}>{item.title}</p>
          {item.body && (
            <p id={bodyId} className={cn('mt-0.5 whitespace-pre-line text-small text-ink-muted', long && !more && 'line-clamp-4')}>
              {item.body}
            </p>
          )}
          {(long || item.evidenceUrl) && (
            <div className="flex flex-wrap items-center gap-x-4">
              {long && (
                <Button type="button" variant="link" size="sm" inset="flush" className="whitespace-normal"
                  aria-controls={bodyId} aria-expanded={more} onClick={() => setMore(!more)}>
                  {more ? 'Less' : 'More'}
                </Button>
              )}
              {item.evidenceUrl && (
                <Button variant="link" size="sm" inset="flush" className="whitespace-normal" data-testid={`link-inbox-why-${item.id}`} asChild>
                  {/^https:\/\//i.test(item.evidenceUrl)
                    ? <a href={item.evidenceUrl} target="_blank" rel="noreferrer"><HelpCircle aria-hidden /> Why? <ExternalLink aria-hidden /></a>
                    : <Link href={item.evidenceUrl}><HelpCircle aria-hidden /> Why?</Link>}
                </Button>
              )}
            </div>
          )}
        </div>

        {!open ? (
          <p className="text-sm" data-testid={`text-inbox-answer-${item.id}`}>
            <span className="font-medium">{item.answer}</span>
            <span className={cn('text-sm text-muted-foreground', !receipt && 'block')}>
              {receipt && item.answeredBy && ' · '}{item.answeredBy ?? ''}{item.answeredAt ? ` · ${ago(item.answeredAt)}` : ''}
            </span>
            {receipt && <span data-testid={`receipt-inbox-${item.id}`} className={cn('block text-small', item.delivery === 'acknowledged' || item.ownerFollowUp?.length === 0 ? 'text-ink-muted' : 'text-warn')}>{receipt}</span>}
          </p>
        ) : item.type === 'purchase_approval' && purchaseOwner !== 'owner' ? (
          <p className="text-sm text-muted-foreground">{purchaseOwner === 'unavailable' ? ownerSetupMessage : 'Waiting for Ben.'}</p>
        ) : canAnswer ? (
          approval && item.type === 'parking_ticket' ? (
            // A parking ticket (docs/features/parking-tickets.md): pay it, dispute it, or don't pay it.
            <div className={cn(approvalChoices, 'w-fit max-w-full gap-2')}>
              <Button size="sm" inset="compact" className={peerLabel} onClick={() => answer.mutate({ answer: 'Approve', outcome: 'approved' })} disabled={answer.isPending} data-testid={`button-approve-${item.id}`}><Check /> Approve</Button>
              <Button size="sm" inset="compact" className={peerLabel} variant="outline" onClick={() => answer.mutate({ answer: 'Dispute', outcome: 'declined' })} disabled={answer.isPending} data-testid={`button-dispute-${item.id}`}>Dispute</Button>
              <Button size="sm" inset="compact" className={peerLabel} variant="outline" onClick={() => answer.mutate({ answer: "Don't pay", outcome: 'declined' })} disabled={answer.isPending} data-testid={`button-decline-${item.id}`}><X /> Don’t pay</Button>
            </div>
          ) : approval ? (
            <div className={cn(approvalChoices, 'w-fit max-w-full gap-2')}>
              <Button size="sm" inset="compact" className={peerLabel} onClick={() => answer.mutate({ outcome: 'approved' })} disabled={answer.isPending} data-testid={`button-approve-${item.id}`}><Check /> Approve</Button>
              <Button size="sm" inset="compact" className={peerLabel} variant="outline" onClick={() => answer.mutate({ outcome: 'declined' })} disabled={answer.isPending} data-testid={`button-decline-${item.id}`}><X /> Decline</Button>
              {item.type === 'payment_run' && item.options.includes('Paid') && (
                <Button size="sm" inset="compact" className={peerLabel} variant="outline" onClick={() => answer.mutate({ outcome: 'paid' })} disabled={answer.isPending} data-testid={`button-paid-${item.id}`}>Mark paid</Button>
              )}
            </div>
          ) : (
            <div className="space-y-2">
              {item.options.length > 0 && (
                <div className="space-y-2">
                  <p role="status" className="text-xs text-muted-foreground">
                    {item.ownerFollowUp ? (answer.isPending ? 'Saving…' : 'Private · Saves your decision here.')
                      : answer.isPending ? 'Sending ' + (answer.variables?.answer ?? 'answer') + '…' : 'Tap an option to send your answer.'}
                  </p>
                  <div className={cn(item.options.length <= 2 ? peerRow('fit') : peerRow('commands'), 'w-fit max-w-full auto-rows-fr gap-2')}>
                    {item.options.map((o, i) => (
                      <Button key={o} size={item.options.length > 2 ? 'sm' : 'default'} variant={answer.isPending && answer.variables?.answer === o ? 'default' : 'outline'}
                        className={cn(peerLabel, 'min-w-0 text-center')} onClick={() => answer.mutate({ answer: o })}
                        disabled={answer.isPending} data-testid={`button-answer-${item.id}-${i}`}>
                        {o}
                      </Button>
                    ))}
                  </div>
                </div>
              )}
              <ReplyField
                label="Your answer"
                sendLabel={item.ownerFollowUp ? 'Save answer' : 'Send answer'}
                value={own}
                onChange={setOwn}
                pending={answer.isPending}
                onSend={answerText => answer.mutate({ answer: answerText })}
                inputTestId={`input-answer-${item.id}`}
                sendTestId={`button-send-${item.id}`}
              />
            </div>
          )
        ) : null}
    </div>
  );
}
