import { DisclosureSummary } from '@/components/ui/disclosure';
import { Checkbox } from '@/components/ui/checkbox';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { MailQuestion } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router';
import type { EngineeringReview, Finding } from '@shared/engineering';
import {
  supplierTopics,
  type InquiryEvent,
  type InquiryQueueData,
  type SupplierInquiry,
  type SupplierTopic,
} from '@shared/engineering-inquiries';
import { Banner, Button, Dialog, Field, Input, Select, Textarea } from '../../components/ui';
import { errorMessage } from '../../lib/api';
import { osFetch } from '../../lib/osApi';
import { when } from '../consultations/api';
import './inquiries.css';

const path = '/engineering/inquiries';
const key = ['engineering', 'inquiries'];
const topics: Record<SupplierTopic, string> = {
  audio: 'Control4 audio distribution',
  mount: 'Display mounting',
  lock: 'Door preparation',
  driver: 'Control and drivers',
  power: 'Power requirements',
  signal: 'Signal path',
  compatibility: 'Compatibility and accessories',
};
const states = {
  draft: 'Draft',
  sending: 'Sending',
  sent: 'Awaiting reply',
  reply: 'Review evidence',
  uncertain: 'Check delivery',
  failed: 'Declined by email service',
  closed: 'Closed',
};
const reasons = {
  testing: 'Return to testing',
  alternate: 'Review another design',
  reviewed: 'Evidence reviewed',
  cancelled: 'Cancel inquiry',
};
const overdue = (t: SupplierInquiry) => !!t.dueAt && Date.parse(t.dueAt) <= Date.now();
const label = (t: SupplierInquiry) => (overdue(t) ? 'Follow-up due' : states[t.state]);
const url = (t: SupplierInquiry) => '/quotes/' + encodeURIComponent(t.quoteId) + '?tab=engineering';
function useThreads(quoteId?: string) {
  return useQuery({
    queryKey: [...key, quoteId],
    queryFn: () => osFetch<InquiryQueueData>(path + (quoteId ? '?quoteId=' + encodeURIComponent(quoteId) : '')),
    gcTime: 0,
    staleTime: 30000,
    retry: false,
    refetchInterval: 60000,
  });
}

function History({ events }: { events: InquiryEvent[] }) {
  return (
    <ol className="eng-inquiry-log">
      {events.map((e, i) => (
        <li key={i}>
          <div className="small muted">
            {e.kind === 'document' || (e.kind === 'reply' && !e.mailId) ? e.at.slice(0, 10) : when(e.at)}
          </div>
          {e.kind === 'approved' && (
            <details>
              <DisclosureSummary density="inline">Approved for {e.message.to}</DisclosureSummary>
              <p className="prewrap">{e.message.body}</p>
            </details>
          )}
          {(e.kind === 'sent' || e.kind === 'failed' || e.kind === 'uncertain') && (
            <span>{e.kind === 'sent' ? 'Accepted by email service' : states[e.kind]}</span>
          )}
          {e.kind === 'closed' && <span>{reasons[e.reason]}</span>}
          {(e.kind === 'document' || e.kind === 'reply') && (
            <>
              <strong>
                {e.kind === 'document' ? 'Document' : 'Reply'} · {e.from}
              </strong>
              <p className="small muted">
                {e.mailId ? 'Asked about' : 'Models'} · {e.models}
              </p>
              <p className="prewrap">{e.excerpt}</p>
              {e.url && (
                <a href={e.url} target="_blank" rel="noreferrer">
                  View source
                </a>
              )}
            </>
          )}
        </li>
      ))}
    </ol>
  );
}
function Conversation({
  initial,
  revision,
  close,
}: {
  initial: SupplierInquiry;
  revision?: string;
  close: () => void;
}) {
  const client = useQueryClient();
  const [t, setThread] = useState(initial);
  const d = t.draft;
  const [topic, setTopic] = useState(d.topic);
  const [to, setTo] = useState(d.to);
  const [days, setDays] = useState(String(d.days));
  const [watch, setWatch] = useState(false);
  const [mode, setMode] = useState<'main' | 'approve' | 'attach' | 'close'>('main');
  const [kind, setKind] = useState<'reply' | 'document'>('reply');
  const [from, setFrom] = useState(d.to);
  const [models, setModels] = useState(d.models.join(', '));
  const [date, setDate] = useState(new Date().toISOString().slice(0, 10));
  const [excerpt, setExcerpt] = useState('');
  const [source, setSource] = useState('');
  const [reason, setReason] = useState<keyof typeof reasons>(
    overdue(t) ? 'testing' : t.state === 'reply' ? 'reviewed' : 'cancelled',
  );
  const update = useMutation({
    mutationFn: ({ draft, body }: { draft?: boolean; body: unknown }) =>
      osFetch<SupplierInquiry>(path + (draft ? '/draft' : '/action'), { method: 'POST', body }),
    onSuccess: (result) => {
      setThread(result);
      setMode('main');
      setTo(result.draft.to);
      setWatch(false);
      setExcerpt('');
      setSource('');
      void client.invalidateQueries({ queryKey: key });
    },
    onError: () => {
      void client.invalidateQueries({ queryKey: key });
    },
  });
  const pending = update.isPending;
  const ref = { id: t.id, version: t.version };
  const dirty = d.to !== to || d.topic !== topic || d.days !== Number(days) || (revision && d.revision !== revision);
  const sent = t.events.some((e) => e.kind === 'sent');
  const uncertain = t.events.some((e) => e.kind === 'uncertain');
  const canDraft = revision && !uncertain && t.state !== 'sending';
  const switchMode = (next: typeof mode) => {
    update.reset();
    setMode(next);
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !pending) close();
      }}
      title={
        mode === 'approve'
          ? 'Approve this email?'
          : mode === 'attach'
            ? 'Attach supplier evidence'
            : mode === 'close'
              ? 'Close supplier inquiry?'
              : 'Supplier inquiry'
      }
      description={topics[d.topic] + ' · ' + label(t)}
      footer={
        <>
          <Button disabled={pending} onClick={() => (mode === 'main' ? close() : switchMode('main'))}>
            {mode === 'main' ? 'Done' : 'Back'}
          </Button>
          {mode === 'approve' && (
            <Button
              variant="primary"
              pending={pending}
              disabled={!!dirty}
              onClick={() => update.mutate({ body: { ...ref, action: 'approve-send', watch } })}
            >
              Approve and send {d.followup ? 'follow-up' : 'email'}
            </Button>
          )}
          {mode === 'attach' && (
            <Button
              variant="primary"
              pending={pending}
              disabled={!from.trim() || !models.trim() || !date || excerpt.trim().length < 3}
              onClick={() =>
                update.mutate({ body: { ...ref, action: 'attach', kind, from, models, date, excerpt, url: source } })
              }
            >
              Save evidence
            </Button>
          )}
          {mode === 'close' && (
            <Button
              variant="primary"
              pending={pending}
              onClick={() => update.mutate({ body: { ...ref, action: 'close', reason } })}
            >
              Close inquiry
            </Button>
          )}
        </>
      }
    >
      <div className="stack eng-inquiry">
        {mode === 'main' && (
          <>
            {t.dueAt && (
              <Banner kind={overdue(t) ? 'warn' : undefined}>
                {overdue(t) ? 'Follow-up due' : 'Follow up by'} {when(t.dueAt)}. No automatic follow-ups.{' '}
                {overdue(t) &&
                  'If support cannot help, return to the finding to schedule a test or compare another design.'}
              </Banner>
            )}
            {t.pollError && (
              <Banner kind="warn">
                Reply lookup is unavailable. Check the company mailbox or attach evidence here.
              </Banner>
            )}
            {t.watching && !t.pollError && (
              <p className="small muted">Checking the company mailbox for a matching reply.</p>
            )}
            {uncertain && (
              <Banner kind="warn">
                Delivery is uncertain. Check the mailbox or provider before contacting support. Automatic retries and
                further sends are blocked.
              </Banner>
            )}
            {!!t.events.length && <History events={t.events} />}
            {t.state === 'reply' && (
              <Banner>
                Confirm the exact question and model before relying on this evidence. The finding stays open and no
                purchase is authorized.
              </Banner>
            )}
            {!revision && (
              <Link to={url(t)} onClick={close}>
                Open the proposal to review this finding
              </Link>
            )}
            {canDraft && (
              <>
                <Field
                  label="Manufacturer or distributor email"
                  hint={
                    sent ? 'Follow-ups keep the original recipient.' : 'Confirm the support address before sending.'
                  }
                >
                  {(props) => (
                    <Input
                      {...props}
                      type="email"
                      autoComplete="off"
                      value={to}
                      disabled={sent || pending}
                      onChange={(e) => setTo(e.target.value.trim())}
                    />
                  )}
                </Field>
                <div className="eng-inquiry-options">
                  <Field label="Question">
                    {(props) => (
                      <Select
                        {...props}
                        disabled={pending}
                        value={topic}
                        onChange={(e) => setTopic(e.target.value as SupplierTopic)}
                      >
                        {Object.entries(topics).map(([id, name]) => (
                          <option key={id} value={id}>
                            {name}
                          </option>
                        ))}
                      </Select>
                    )}
                  </Field>
                  <Field label="Follow up in days">
                    {(props) => (
                      <Input
                        {...props}
                        disabled={pending}
                        type="number"
                        min={1}
                        max={30}
                        value={days}
                        onChange={(e) => setDays(e.target.value)}
                      />
                    )}
                  </Field>
                </div>
                {dirty && <p>{supplierTopics[topic]}</p>}
                {(dirty || t.state !== 'draft') && (
                  <Button
                    pending={pending}
                    disabled={Number(days) < 1 || Number(days) > 30 || !Number.isInteger(Number(days))}
                    onClick={() =>
                      update.mutate({
                        draft: true,
                        body: {
                          quoteId: t.quoteId,
                          findingId: t.findingId,
                          revision,
                          previous: ref,
                          to,
                          topic,
                          days: Number(days),
                        },
                      })
                    }
                  >
                    {sent ? 'Prepare follow-up' : t.state === 'draft' ? 'Update draft' : 'Prepare draft'}
                  </Button>
                )}
              </>
            )}
            {d.links.length > 0 && (
              <details>
                <DisclosureSummary density="inline">Supporting links · internal only</DisclosureSummary>
                {d.links.map((link) => (
                  <p key={link}>
                    <a href={link} target="_blank" rel="noreferrer">
                      {link}
                    </a>
                  </p>
                ))}
              </details>
            )}
            {!d.models.length && (
              <Banner kind="warn">
                A supported catalog model is required to send. You can still attach a reply or dealer document.
              </Banner>
            )}
          </>
        )}
        {(mode === 'approve' || (mode === 'main' && t.state === 'draft' && !dirty)) && (
          <>
            <div className="eng-inquiry-preview">
              <p>
                From {d.from}
                <br />
                To {d.to || '—'}
                <br />
                Replies to {d.replyTo}
              </p>
              <strong>{d.subject}</strong>
              <p className="prewrap">{d.body}</p>
            </div>
            {mode === 'approve' ? (
              <>
                <p>
                  Check that the recipient and equipment are correct. We’ll remind you in {d.days} days if a reply is
                  missing.
                </p>
                <label className="small">
                  <Checkbox checked={watch} onChange={(e) => setWatch(e.target.checked)} /> Check my linked
                  company Gmail for this sender and subject for up to 45 days. Save matching reply excerpts here.
                </label>
              </>
            ) : (
              canDraft && (
                <Button
                  variant="primary"
                  disabled={!d.to || !d.models.length || pending}
                  onClick={() => switchMode('approve')}
                >
                  Review email
                </Button>
              )
            )}
          </>
        )}
        {mode === 'main' && t.state !== 'sending' && (
          <div className="row eng-between">
            <Button disabled={pending} onClick={() => switchMode('attach')}>
              Attach evidence
            </Button>
            {t.state !== 'closed' && (
              <Button variant="ghost" disabled={pending} onClick={() => switchMode('close')}>
                Close inquiry
              </Button>
            )}
          </div>
        )}
        {mode === 'attach' && (
          <>
            <Field label="Source">
              {(props) => (
                <Select {...props} value={kind} onChange={(e) => setKind(e.target.value as typeof kind)}>
                  <option value="reply">Support reply</option>
                  <option value="document">Dealer document</option>
                </Select>
              )}
            </Field>
            <Field label="Sender or publisher">
              {(props) => <Input {...props} value={from} maxLength={160} onChange={(e) => setFrom(e.target.value)} />}
            </Field>
            <Field label="Received or published">
              {(props) => <Input {...props} value={date} type="date" onChange={(e) => setDate(e.target.value)} />}
            </Field>
            <Field label="Models covered">
              {(props) => (
                <Input {...props} value={models} maxLength={600} onChange={(e) => setModels(e.target.value)} />
              )}
            </Field>
            <Field label="Supporting passage" hint="Leave out client details, access codes and pricing.">
              {(props) => (
                <Textarea
                  {...props}
                  rows={5}
                  maxLength={2000}
                  value={excerpt}
                  onChange={(e) => setExcerpt(e.target.value)}
                />
              )}
            </Field>
            <Field label="HTTPS document link (optional)">
              {(props) => (
                <Input {...props} type="url" value={source} onChange={(e) => setSource(e.target.value.trim())} />
              )}
            </Field>
          </>
        )}
        {mode === 'close' && (
          <>
            <Field label="Next step">
              {(props) => (
                <Select {...props} value={reason} onChange={(e) => setReason(e.target.value as typeof reason)}>
                  {Object.entries(reasons).map(([id, name]) => (
                    <option key={id} value={id}>
                      {name}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
            <p>
              This stops reply checks and reminders. The proposal finding stays open. Schedule testing or change the
              design from the proposal.
            </p>
          </>
        )}
        {update.isError && <Banner kind="warn">{errorMessage(update.error)}</Banner>}
      </div>
    </Dialog>
  );
}

export function InquiryAction({
  review,
  finding,
  disabled,
}: {
  review: EngineeringReview;
  finding: Finding;
  disabled: boolean;
}) {
  const quoteId = review.context.quoteId;
  const q = useThreads(quoteId);
  const [selected, open] = useState<SupplierInquiry>();
  const start = useMutation({
    mutationFn: () =>
      osFetch<SupplierInquiry>(path + '/draft', {
        method: 'POST',
        body: { quoteId, findingId: finding.id, revision: review.revision },
      }),
    onSuccess: (t) => {
      open(t);
      void q.refetch();
    },
    onError: () => {
      void q.refetch();
    },
  });
  if (!q.data?.owner) return null;
  const t = q.data.threads.find((row) => row.findingId === finding.id);
  const ready =
    !disabled && !review.stale && !!review.reviewedAt && review.status !== 'queued' && review.status !== 'researching';
  if (!ready && !t) return null;
  return (
    <>
      <Button
        size="s"
        variant="ghost"
        icon={<MailQuestion size={16} aria-hidden />}
        pending={start.isPending}
        onClick={() => (t ? open(t) : start.mutate())}
      >
        {t ? 'Supplier · ' + label(t) : 'Ask supplier'}
      </Button>
      {start.isError && !t && <span role="alert">{errorMessage(start.error)}</span>}
      {selected && (
        <Conversation initial={selected} revision={ready ? review.revision : undefined} close={() => open(undefined)} />
      )}
    </>
  );
}
export function InquiryQueue() {
  const q = useThreads();
  const [selected, open] = useState<SupplierInquiry>();
  if (q.isError)
    return (
      <Banner kind="warn">
        Supplier inquiries are unavailable.{' '}
        <Button size="s" onClick={() => void q.refetch()}>
          Retry
        </Button>
      </Banner>
    );
  if (!q.data?.owner) return null;
  const rows = q.data.threads
    .filter((t) => t.state !== 'closed')
    .sort((a, b) => Number(overdue(b)) - Number(overdue(a)));
  return (
    <details className="card eng-source">
      <DisclosureSummary density="row" className="eng-inquiry-summary">
        Supplier inquiries · {rows.length} open{rows.some(overdue) && ' · Follow-up due'}
      </DisclosureSummary>
      {rows.length ? (
        <ul className="eng-list">
          {rows.map((t) => (
            <li key={t.id} className="row eng-between eng-inquiry-summary">
              <div className="grow">
                <strong>{t.draft.models.join(', ') || topics[t.draft.topic]}</strong>
                <p className="small muted">
                  {t.draft.to || 'No recipient'} · {label(t)}
                  {t.dueAt && ' · ' + when(t.dueAt)}
                </p>
              </div>
              <Button size="s" onClick={() => open(t)}>
                View thread
              </Button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="small muted eng-inquiry-summary">
          Use Ask supplier on an open finding to prepare a private draft. Every send needs your approval.
        </p>
      )}
      {selected && <Conversation initial={selected} close={() => open(undefined)} />}
    </details>
  );
}
