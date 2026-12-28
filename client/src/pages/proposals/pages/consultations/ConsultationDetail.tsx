import { formatPhone } from '@shared/phone';
import { DisclosureSummary } from '@/components/ui/disclosure';
import { ClientResult, ClientResults } from '@/components/ds/client-result';
import { PendingProducts } from '../../components/quote/PendingProducts';
import { NetworkPlanner } from '@/components/network/NetworkPlanner';
// One consultation (CNS-060..CNS-064): the transcript by speaker, the recorder's summary, the customer (pick or
// change), open questions, the saved draft (by room) and the proposal it became, Retry / Draft again,
// and each run's time and estimated cost.
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { FileText, HelpCircle, RefreshCw, Search, Sparkles, UserRound } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Link, useParams } from 'react-router';
import { formatCents } from '@shared/proposals/money';
import { NOTES_ONLY } from '@shared/consultations';
import type { ConsultationDetail as Detail } from '@shared/consultations';
import { ButtonLink, Badge, Banner, Button, Dialog, ErrorState, Field, Input, Loading, PageHeader, Textarea } from '../../components/ui';
import { errorMessage } from '../../lib/api';
import { osFetch, type CustomerHit } from '../../lib/osApi';
import { CONSULTATIONS_KEY, minutes, STATUS_TONE, useConsultation, when } from './api';
import { Estimating } from './Estimating';
import './consultations.css';

const clock = (s: number | null) => (s === null ? '' : `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`);

export default function ConsultationDetail() {
  const { consultationId = '' } = useParams();
  const q = useConsultation(consultationId);
  const qc = useQueryClient();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [redrafting, setRedrafting] = useState(false);

  const act = async (what: string, path: string, body: unknown = {}) => {
    setBusy(what);
    setError(null);
    try {
      const res = await osFetch<Detail>(`/consultations/${encodeURIComponent(consultationId)}${path}`, { body });
      qc.setQueryData([...CONSULTATIONS_KEY, consultationId], res);
      await qc.invalidateQueries({ queryKey: CONSULTATIONS_KEY, exact: true });
      return true;
    } catch (e) {
      setError(e);
      return false;
    } finally {
      setBusy(null);
    }
  };

  if (q.isLoading) return <Loading rows={6} />;
  if (q.isError || !q.data) return <ErrorState error={q.error} onRetry={() => q.refetch()} title="This consultation could not be loaded" />;
  const c = q.data;
  const canDraft = Boolean(c.ready.openai && (c.transcript?.trim() || c.segments.length));
  const working = c.status === 'received' || c.status === 'transcribing' || c.status === 'drafting' || busy !== null;

  return (
    <div className="stack-l" data-testid="page-consultation">
      <PageHeader
        title={c.title}
        sub={
          <span className="cns-sub">
            <Badge tone={c.statusLabel === 'Incomplete estimate' ? 'signal' : STATUS_TONE[c.status]}>{busy ? 'Working…' : c.statusLabel}</Badge>
            <span>{[when(c.recordedAt ?? c.createdAt), minutes(c.durationSeconds), c.sourceLabel].filter(Boolean).join(' · ')}</span>
          </span>
        }
        actions={
          <>
            {c.quote && <NetworkPlanner proposalId={c.quote.id} disabled={working} />}
            {c.quote && <ButtonLink variant="primary"><Link to={`/quotes/${c.quote.id}`} data-testid="link-open-draft"><FileText aria-hidden /> Open the draft proposal</Link></ButtonLink>}
          </>
        }
      />
      {!!error && <Banner kind="danger">{errorMessage(error)}</Banner>}
      {working && (
        <Banner kind="info" title={c.status === 'transcribing' ? 'Transcribing the recording…' : c.status === 'drafting' || busy === 'redraft' ? 'Drafting the proposal…' : 'Saving consultation…'}>
          This usually takes a minute or two. The page updates by itself.
        </Banner>
      )}
      {!working && c.statusReason && (
        <Banner
          kind={c.statusReason === NOTES_ONLY ? 'info' : c.status === 'failed' ? 'danger' : c.status === 'needs_person' ? 'warn' : 'info'}
          action={!(c.statusReason === NOTES_ONLY && (c.transcript || c.segments.length || !c.audioUrl && !c.hasUploadedAudio)) && (c.status === 'failed' || c.status === 'needs_person') && !(c.draft && !c.customer) ? (
            <Button size="s" icon={<RefreshCw aria-hidden />} pending={busy === 'retry'} onClick={() => void act('retry', '/retry')} data-testid="button-retry">{c.statusReason === NOTES_ONLY ? 'Transcribe' : 'Retry'}</Button>
          ) : undefined}
        >
          {c.statusReason === NOTES_ONLY ? 'Saved as notes.' : c.statusReason}
        </Banner>
      )}

      <Estimating key={c.id} kind="native" id={c.id} consultationStatus={c.status} />
      <div className="cns-grid">
        <div className="stack-l">
          <CustomerCard c={c} busy={busy} onPick={(customerId) => act('customer', '/customer', { customerId })} />
          {c.openQuestionList.length > 0 && (
            <section className="card card-pad stack" aria-labelledby="cns-q" data-testid="card-open-questions">
              <h2 id="cns-q" className="cns-h"><HelpCircle size={16} aria-hidden /> Open questions</h2>
              <ul className="cns-questions">
                {c.openQuestionList.slice(0,5).map((x) => <li key={x}>{x}</li>)}
              </ul>
              {c.openQuestionList.length>5 && <details className="cns-runs small">
                <DisclosureSummary density="inline">Show {c.openQuestionList.length-5} more review items</DisclosureSummary>
                <ul className="cns-questions">{c.openQuestionList.slice(5).map(x=><li key={x}>{x}</li>)}</ul>
              </details>}
              {canDraft && <div><Button size="s" disabled={working} onClick={()=>setRedrafting(true)}>Add answers and revise</Button></div>}
            </section>
          )}
          {(c.draft || canDraft) && <DraftCard c={c} onRedraft={() => setRedrafting(true)} busy={busy} />}
          {c.runs.length > 0 && <RunsCard runs={c.runs} />}
        </div>
        <section className="card" aria-labelledby="cns-t">
          <div className="card-head">
            <h2 id="cns-t">Transcript</h2>
            <span className="xs muted">{c.segments.length ? `${c.segments.length} turns` : ''}</span>
          </div>
          {c.summary && (
            <div className="card-pad cns-summary">
              <div className="xs muted">Recorder’s summary</div>
              <p className="prewrap small">{c.summary}</p>
            </div>
          )}
          {c.segments.length ? (
            <ol className="cns-segments" data-testid="list-transcript">
              {c.segments.map((s, i) => (
                <li key={i}>
                  <div className="cns-seg-meta">
                    <span className="cns-speaker">{s.speaker}</span>
                    {s.start !== null && <span className="mono xs muted">{clock(s.start)}</span>}
                  </div>
                  <p className="prewrap">{s.text}</p>
                </li>
              ))}
            </ol>
          ) : c.transcript ? (
            <p className="card-pad prewrap small">{c.transcript}</p>
          ) : (
            <p className="card-pad muted small">No transcript yet.{working && (c.audioUrl || c.hasUploadedAudio) ? ' Transcription in progress.' : ''}</p>
          )}
        </section>
      </div>
      {redrafting && canDraft && (
        <RedraftDialog
          pending={busy === 'redraft'}
          again={Boolean(c.draft || c.quote)}
          onClose={() => setRedrafting(false)}
          initialNotes={c.operatorNotes ?? ''}
          questions={c.openQuestionList.slice(0,5)}
          onSubmit={async (notes) => { if (await act('redraft', '/redraft', {notes, confirmLive: true})) setRedrafting(false); }}
        />
      )}
    </div>
  );
}

function CustomerCard({ c, busy, onPick }: { c: Detail; busy: string | null; onPick: (id: string) => Promise<boolean> }) {
  const [open, setOpen] = useState(!c.customer);
  const [q, setQ] = useState('');
  const hits = useQuery({ queryKey: ['os-customers', q], queryFn: () => osFetch<{ customers: CustomerHit[] }>(`/customers?q=${encodeURIComponent(q)}`), enabled: open && q.trim().length > 1 });
  const how = c.customerSource === 'matched' ? 'Matched from the call' : c.customerSource === 'calendar' ? 'From the consultation on the calendar' : c.customerSource === 'picked' ? 'Picked by hand' : null;
  return (
    <section className="card card-pad stack" aria-labelledby="cns-c" data-testid="card-customer">
      <h2 id="cns-c" className="cns-h"><UserRound size={16} aria-hidden /> Customer</h2>
      {c.customer ? (
        <div className="row cns-between">
          <div>
            <strong data-testid="text-customer">{c.customer.name}</strong>
            {how && <div className="xs muted">{how}</div>}
          </div>
          <Button size="s" variant="ghost" onClick={() => setOpen(!open)}>{open ? 'Close' : 'Change'}</Button>
        </div>
      ) : (
        <p className="small muted">Pick who this consultation was with. {c.draft ? 'The draft becomes a proposal for them right away.' : ''}</p>
      )}
      {open && (
        <div className="stack">
          {c.suggestions.filter((s) => s.customerId !== c.customer?.id).length > 0 && (
            <ClientResults aria-label="Suggested customers">
              {c.suggestions.filter((s) => s.customerId !== c.customer?.id).map((s) => (
                <li key={s.customerId}>
                  <ClientResult displayName={s.name} detail={s.why} disabled={busy !== null}
                    onClick={() => void onPick(s.customerId)} data-testid={`button-suggested-${s.customerId}`} />
                </li>
              ))}
            </ClientResults>
          )}
          <Field label="Find a customer">
            {(p) => (
              <div className="input-affix">
                <Search size={15} className="affix" aria-hidden />
                <Input {...p} placeholder="Name, email or phone" value={q} onChange={(e) => setQ(e.target.value)} data-testid="input-cns-customer-search" />
              </div>
            )}
          </Field>
          {(hits.data?.customers ?? []).length > 0 && (
            <ClientResults aria-label="Customers">
              {hits.data!.customers.map((h) => (
                <li key={h.id}>
                  <ClientResult displayName={h.name} disabled={busy !== null}
                    detail={[h.email, formatPhone(h.phone), h.address].filter(Boolean).join(' · ') || 'No contact details'}
                    onClick={() => void onPick(h.id).then((ok) => ok && setOpen(false))} data-testid={`option-cns-customer-${h.id}`} />
                </li>
              ))}
            </ClientResults>
          )}
        </div>
      )}
    </section>
  );
}

function DraftCard({ c, onRedraft, busy }: { c: Detail; onRedraft: () => void; busy: string | null }) {
  const d = c.draft;
  const byRoom = useMemo(() => {
    const m = new Map<string, NonNullable<Detail['draft']>['lines']>();
    for (const l of d?.lines ?? []) m.set(l.room || 'No room', [...(m.get(l.room || 'No room') ?? []), l]);
    return [...m.entries()];
  }, [d]);
  return (
    <section className="card card-pad stack" aria-labelledby="cns-d" data-testid="card-draft">
      <div className="row cns-between">
        <h2 id="cns-d" className="cns-h"><Sparkles size={16} aria-hidden /> Draft</h2>
        {c.ready.openai && (c.transcript?.trim() || c.segments.length) ? (
          <Button size="s" icon={<RefreshCw aria-hidden />} pending={busy === 'redraft'} disabled={busy !== null || c.status === 'received' || c.status === 'drafting' || c.status === 'transcribing'} onClick={onRedraft} data-testid="button-redraft">
            {d || c.quote ? 'Draft again' : 'Create draft'}
          </Button>
        ) : null}
      </div>
      {!d ? (
        <p className="small muted">OpenAI can prepare a room-by-room draft and flag questions for review.</p>
      ) : (
        <>
          {d.summary && <p className="small">{d.summary}</p>}
          <div className="cns-totals small">
            <span><strong>{formatCents(d.equipmentCents)}</strong> equipment</span>
            <span><strong>{d.laborHours}</strong> labor hours</span>
            <span className="muted">PM, mobilization, service plans and payment terms are added by the pricing rules.</span>
          </div>
          <PendingProducts items={d.pendingProducts} />
          {!!d.pendingProducts?.length && c.quote && (
            <p className="xs muted">This is the original draft. <Link to={'/quotes/' + c.quote.id}>Review current pricing in the proposal</Link></p>
          )}
          {byRoom.map(([room, lines]) => (
            <div key={room} className="cns-room">
              <div className="xs muted cns-room-name">{room}</div>
              <ul className="cns-lines">
                {lines.map((l) => (
                  <li key={l.key}>
                    <span className="cns-qty">{l.quantity}×</span>
                    <span className="cns-name">{l.name}{l.note && <span className="xs muted"> — {l.note}</span>}</span>
                    <span className="cns-price money">{formatCents(l.unitPriceCents)}</span>
                  </li>
                ))}
              </ul>
            </div>
          ))}
          {d.labor.length > 0 && (
            <div className="cns-room">
              <div className="xs muted cns-room-name">Labor</div>
              <ul className="cns-lines">
                {d.labor.map((w) => (
                  <li key={w.key}><span className="cns-qty">{w.hours} h</span><span className="cns-name">{w.description}{w.room ? <span className="xs muted"> — {w.room}</span> : null}</span><span /></li>
                ))}
              </ul>
            </div>
          )}
          {c.operatorNotes && <p className="xs muted">Drafted with your notes: “{c.operatorNotes}”</p>}
        </>
      )}
    </section>
  );
}

function RunsCard({ runs }: { runs: Detail['runs'] }) {
  return (
    <details className="card card-pad cns-runs">
      <DisclosureSummary density="inline" className="small">Runs ({runs.length}): time and estimated cost</DisclosureSummary>
      <ul className="stack xs">
        {runs.map((r) => (
          <li key={r.id}>
            <strong>{r.kind === 'draft' ? 'Draft' : 'Transcription'}</strong> · {when(r.startedAt)} · {r.status === 'ok' ? 'done' : r.status.replace('_', ' ')}
            {r.ms ? ` · ${Math.round(r.ms / 1000)} s` : ''}
            {r.kind === 'draft' && ` · ${r.inputTokens.toLocaleString()} in / ${r.outputTokens.toLocaleString()} out tokens (${r.cacheReadTokens.toLocaleString()} cached) · about $${(r.costCents / 100).toFixed(2)} · ${r.toolCalls} tool calls${r.rejectedCalls ? `, ${r.rejectedCalls} refused` : ''}`}
            {r.model ? ` · ${r.model}` : ''}
            {r.error && <div className="muted">{r.error}</div>}
          </li>
        ))}
      </ul>
    </details>
  );
}

function RedraftDialog({ again, pending, onClose, onSubmit, questions, initialNotes }: {
  again: boolean; pending: boolean; onClose: () => void; onSubmit: (notes:string) => Promise<void>; questions:string[]; initialNotes:string;
}) {
  const [notes,setNotes] = useState(initialNotes);
  const label = again ? 'Draft again' : 'Create draft';
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && !pending && onClose()}
      title={label}
      description="Send this transcript to OpenAI to prepare a room-by-room proposal with questions for review."
      footer={
        <>
          <Button onClick={onClose} disabled={pending}>Cancel</Button>
          <Button variant="primary" pending={pending} onClick={() => void onSubmit(notes)} data-testid="button-confirm-redraft">{pending ? 'Drafting…' : label}</Button>
        </>
      }
    >
      <div className="stack">
        {questions.length>0 && <ul className="cns-questions">{questions.map(q=><li key={q}>{q}</li>)}</ul>}
        <Field label="Confirmed project details" hint="Optional. Keep answers that still apply. These details go to OpenAI with the original transcript.">
          {props=><Textarea {...props} data-testid="input-redraft-notes" rows={4} disabled={pending} value={notes} onChange={e=>setNotes(e.target.value)} placeholder="We will pull two Cat6 cables to each of three TVs through the open basement."/>}
        </Field>
        <p className="small muted">Uses paid API credits. Review quantities, pricing and labor before presenting. Nothing is sent to the client.</p>
      </div>
    </Dialog>
  );
}
