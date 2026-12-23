import { useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import { Camera, CheckCircle2, Eye, FileCheck2, GitCompare, Presentation, ExternalLink, Printer } from 'lucide-react';
import { useMemo, useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import { calculateQuote } from '@shared/proposals/calc';
import { summaryAllowances, buildCustomerDocument, compareDocuments, SECTION_LABELS, type CustomerDocument } from '@shared/proposals/document';
import { formatCents } from '@shared/proposals/money';
import { compareDateOnly, formatInstant, formatDateOnly } from '@shared/proposals/dates';
import type { Client, Opportunity, Quote, Workspace } from '@shared/proposals/schemas';
import { ProposalDocument } from '../../../components/proposal/ProposalDocument';
import {
  acceptProposal,
  fetchPublication,
  fetchPublications,
  publicationKey,
  publicationsKey,
  publishProposal,
  requestManagerReview,
  shortFingerprint,
  type PublicationSummary,
} from '../../../components/proposal/api';
import { Badge, Banner, Button, Checkbox, Dialog, ErrorState, Field, Input, Loading, Textarea, useToast, IssueList } from '../../../components/ui';
import { ApiError, errorMessage } from '../../../lib/api';
import { WORKSPACE_KEY } from '../../../lib/workspace';
import { contentOfDraft, type Draft, type DraftValidation } from './useQuoteDraft';

export function ReviewTab({
  quote,
  draft,
  dirty,
  validation,
  ws,
  client,
  opportunity,
  onSave,
  saving,
  previewActions,
  onPrint,
}: {
  quote: Quote;
  draft: Draft;
  dirty: boolean;
  validation: DraftValidation;
  ws: Workspace;
  client: Client | null;
  opportunity: Opportunity | null;
  onSave: () => Promise<boolean>;
  saving: boolean;
  previewActions: (held: boolean) => ReactNode;
  onPrint?: () => void;
}) {
  const qc = useQueryClient();
  const toast = useToast();
  const pubs = useQuery({ queryKey: publicationsKey(quote.id), queryFn: ({ signal }) => fetchPublications(quote.id, signal),
    refetchOnMount: 'always' });
  const [busy, setBusy] = useState<null | 'capture' | 'present' | 'review'>(null);
  const [confirmPresent, setConfirmPresent] = useState(false);
  const [approvalOpen, setApprovalOpen] = useState(false);
  const [compare, setCompare] = useState<{ a: string; b: string } | null>(null);
  const expired = !!quote.expiresOn && compareDateOnly(quote.expiresOn, ws.today) < 0;

  const localDoc = useMemo<CustomerDocument | null>(() => {
    if (validation.issues.length || !client) return null;
    try {
      const content = contentOfDraft(draft);
      const doc = buildCustomerDocument({
        content,
        number: quote.number,
        version: quote.version,
        expiresOn: draft.expiresOn,
        projectName: opportunity?.name ?? '',
        company: ws.company,
        client: { name: client.name, contact: client.contact, email: client.email, phone: client.phone, address: opportunity?.siteAddress ?? client.address },
      });
      return { ...doc, allowances: summaryAllowances(content, calculateQuote(content)) };
    } catch {
      return null;
    }
  }, [draft, validation.issues.length, client, opportunity, quote.number, quote.version, ws.company]);

  const current = pubs.data?.current ?? null;
  const engineeringHold = pubs.data?.engineeringHold;
  const estimate = pubs.data?.estimateReview;
  const preventPresentation = !!engineeringHold || pubs.isError || pubs.isFetching || estimate === 'pending' || estimate === 'required';
  const previewDoc = dirty || !current ? localDoc : { ...current.document, allowances: current.allowances };
  const publications = pubs.data?.publications ?? [];
  const matching = publications.find((p) => current && p.fingerprint === current.fingerprint);

  const refresh = async () => {
    await Promise.all([qc.invalidateQueries({ queryKey: publicationsKey(quote.id) }), qc.invalidateQueries({ queryKey: WORKSPACE_KEY })]);
  };

  const requestReview = async () => {
    if (!current || !pubs.data || estimate !== 'required' || busy || dirty) return;
    setBusy('review');
    try {
      const result = await requestManagerReview({ quoteId: quote.id, expectedFingerprint: current.fingerprint, revision: pubs.data.revision });
      if (result.requested) toast.show({ kind: 'success', message: 'Estimate review requested in Inbox. Nothing was presented or sent.' });
    } catch (e) {
      toast.show({ kind: 'error', message: errorMessage(e) });
    } finally {
      await pubs.refetch();
      setBusy(null);
    }
  };

  const doPublish = async (action: 'capture' | 'present') => {
    if (!current) return;
    setBusy(action);
    try {
      const res = await publishProposal({ quoteId: quote.id, expectedFingerprint: current.fingerprint, action });
      toast.show({
        kind: 'success',
        message:
          action === 'present'
            ? `${quote.number} v${quote.version} recorded as Presented. Nothing was sent to the client.`
            : res.created
              ? 'Fixed snapshot preserved.'
              : 'This exact version was already preserved — no duplicate was created.',
      });
      setConfirmPresent(false);
    } catch (e) {
      toast.show({ kind: 'error', message: errorMessage(e) });
    } finally {
      setBusy(null);
      await refresh();
    }
  };

  const status = quote.status;
  const blockers: string[] = [];
  if (dirty) blockers.push('Save your changes first — snapshots are taken from the saved proposal.');
  if (validation.issues.length) blockers.push('Fix the validation issues listed above.');
  if (!current && !pubs.isLoading) blockers.push(pubs.data?.currentError ?? 'The saved proposal could not be prepared.');
  const presentBlockers = [...blockers];
  if (status === 'open') {
    if ((current?.document.includedItemCount ?? 0) === 0) presentBlockers.push('Add at least one included line.');
    if (expired) presentBlockers.push(`The proposal expired on ${formatDateOnly(quote.expiresOn)} — update “Valid through”.`);
    if (opportunity && (opportunity.stage === 'won' || opportunity.stage === 'lost')) presentBlockers.push('The opportunity is closed.');
  }

  return (
    <div className="qe-review">
      <div className="stack-l qe-review-side">
        <div className="card card-pad stack">
          {previewActions(preventPresentation)}
          {engineeringHold ? (
            <Banner kind="danger" title="Presentation on hold">
              <Link to={'/quotes/' + quote.id + '?tab=engineering'}>Review the saved design in Engineering</Link>
            </Banner>
          ) : estimate === 'required' || estimate === 'pending' ? (
            <Banner kind="warn" title="Estimate needs review">
              {estimate === 'pending' ? 'A proposal manager must resolve the review in Inbox.'
                : 'Check network capacity, coverage, parts and labor. Request a proposal manager’s review in Inbox before presenting.'}
            </Banner>
          ) : <p className="small muted">
            Present opens a scrolling proposal. Use the arrow beside Present to choose animated slides. Both views are private and leave the proposal status unchanged.
          </p>}
          {!engineeringHold && estimate === 'required' && (
            <Button disabled={dirty || !current || pubs.isFetching || !!busy} pending={busy === 'review'} onClick={() => void requestReview()}>
              Request estimate review
            </Button>
          )}
          {!engineeringHold && estimate === 'pending' && (
            <Button disabled={!!busy} pending={pubs.isFetching} onClick={() => void pubs.refetch()}>
              Check review status
            </Button>
          )}
        </div>
        {validation.issues.length > 0 && (
          <Banner kind="danger" title={`${validation.issues.length} issue${validation.issues.length === 1 ? '' : 's'} to fix`}>
            <ul className="qe-issues">
              {validation.issues.slice(0, 12).map((i, n) => (
                <li key={n}>{i.message}</li>
              ))}
            </ul>
          </Banner>
        )}

        <div className="card card-pad stack">
          <h2 className="qe-h2">Status & actions</h2>
          <p className="small muted">
            {status === 'open' && (ws.canRelease ? 'Open draft. Save a snapshot as you go. Mark it presented after showing it to the client.' : 'You can save a snapshot or preview this draft privately. Ben reviews and releases the final proposal.')}
            {status === 'presented' && (ws.canRelease ? 'Presented. Record the client’s decision or reopen the proposal to edit it.' : 'Presented. Ben records the client’s decision or reopens the proposal for editing.')}
            {status === 'declined' && 'Declined. Reopen it to make changes, or create a new version.'}
            {status === 'accepted' && 'Accepted. The approved snapshot is preserved and the proposal can no longer change.'}
          </p>
          {dirty && (
            <Banner kind="warn" title="Unsaved changes" action={<Button size="s" variant="primary" pending={saving} onClick={() => void onSave()}>Save</Button>}>
              The preview here shows your draft. Opening either full-page view or printing saves your changes first.
            </Banner>
          )}
          {status !== 'accepted' && (
            <div className="stack" style={{ gap: 8 }}>
              <Button icon={<Camera aria-hidden />} disabled={blockers.length > 0 || !current} pending={busy === 'capture'} onClick={() => void doPublish('capture')}>
                Preserve fixed snapshot
              </Button>
              {ws.canRelease && status === 'open' && (
                <Button variant="primary" icon={<Presentation aria-hidden />} disabled={preventPresentation || presentBlockers.length > 0 || !current} onClick={() => setConfirmPresent(true)}>
                  Mark as presented…
                </Button>
              )}
              {ws.canRelease && status === 'presented' && (
                <Button variant="primary" icon={<FileCheck2 aria-hidden />} disabled={preventPresentation || dirty || !matching} onClick={() => setApprovalOpen(true)}>
                  Record offline approval…
                </Button>
              )}
              {(status === 'open' ? presentBlockers : blockers).length > 0 && (
                <ul className="qe-issues xs muted">
                  {(status === 'open' ? presentBlockers : blockers).map((b) => (
                    <li key={b}>{b}</li>
                  ))}
                </ul>
              )}
              {status === 'presented' && !matching && !dirty && <p className="xs muted">No preserved snapshot matches the current saved proposal. Preserve one first.</p>}
            </div>
          )}
          {status === 'accepted' && quote.acceptanceSnapshot && (
            <div className="qe-accepted">
              <CheckCircle2 aria-hidden />
              <div className="small">
                {quote.acceptanceSnapshot.method === 'e_signature' ? (
                  <>Signed by <strong>{quote.acceptanceSnapshot.approverName}</strong> with ProTech Sign on {formatInstant(quote.acceptanceSnapshot.acceptedAt)}.</>
                ) : (
                  <>
                    Approval reported by <strong>{quote.acceptanceSnapshot.approverName}</strong>, recorded by {quote.acceptanceSnapshot.recordedBy} on{' '}
                    {formatInstant(quote.acceptanceSnapshot.acceptedAt)}.
                    <div className="xs muted">Offline approval record — not an electronic signature.</div>
                  </>
                )}
                {quote.acceptedPublicationId && (
                  <Link to={`/proposal/${quote.acceptedPublicationId}`} className="xs">
                    Open approved snapshot
                  </Link>
                )}
              </div>
            </div>
          )}
          <p className="xs muted">{pubs.data?.delivery.explanation ?? 'Saving a snapshot sends nothing.'}</p>
        </div>

        <details className="card" open={publications.length > 0 || pubs.isError}>
          <summary className="card-head cursor-pointer">
            <span className="qe-h2">Fixed snapshots</span>
            <span className="xs muted">
              {publications.length} / {pubs.data?.limit ?? 50}
            </span>
          </summary>
          {pubs.isLoading ? (
            <div className="card-body">
              <Loading rows={2} />
            </div>
          ) : pubs.isError ? (
            <ErrorState error={pubs.error} onRetry={() => pubs.refetch()} />
          ) : publications.length === 0 ? (
            <div className="card-body small muted">No snapshots yet. Preserving one stores an unchangeable copy of exactly what you reviewed.</div>
          ) : (
            <ul className="qe-snaps">
              {publications.map((p, i) => {
                const prev = publications[i + 1];
                const acc = p.events.find((e) => e.kind === 'offline_acceptance' || e.kind === 'signed_acceptance');
                return (
                  <li key={p.id} className="qe-snap">
                    <div className="grow" style={{ minWidth: 0 }}>
                      <div className="row" style={{ gap: 6 }}>
                        <strong className="small">{formatInstant(p.createdAt)}</strong>
                        {current && p.fingerprint === current.fingerprint && <Badge tone="primary" plain>Matches saved</Badge>}
                        {acc && <Badge tone="success">{acc.kind === 'signed_acceptance' ? 'Signed by the client' : 'Approval recorded'}</Badge>}
                      </div>
                      <div className="xs muted">
                        <span className="money">{formatCents(p.totalCents)}</span> · <span className="mono">{shortFingerprint(p.fingerprint)}</span>
                        {acc && ` · ${acc.kind === 'signed_acceptance' ? 'signed' : 'reported'} by ${acc.approverName}`}
                      </div>
                    </div>
                    <div className="row" style={{ gap: 4 }}>
                      {prev && (
                        <Button size="s" variant="ghost" icon={<GitCompare aria-hidden />} onClick={() => setCompare({ a: prev.id, b: p.id })} aria-label={`Compare snapshot from ${formatInstant(p.createdAt)} with the previous one`}>
                          Compare
                        </Button>
                      )}
                      <Link className="btn btn-ghost btn-s" to={`/proposal/${p.id}`} aria-label={`Open snapshot from ${formatInstant(p.createdAt)}`}>
                        <ExternalLink aria-hidden /> Open
                      </Link>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </details>
      </div>

      <div className="qe-preview-wrap">
        <div className="row-between qe-preview-bar">
          <div className="row" style={{ gap: 6 }}>
            <Eye size={16} aria-hidden />
            <strong className="small">{dirty ? 'Preview of unsaved draft' : 'Preview of saved proposal'}</strong>
            <Badge tone="info" plain>
              Private staff view
            </Badge>
          </div>
          <Button size="s" icon={<Printer aria-hidden />} disabled={!onPrint || !!busy} onClick={onPrint}>
            Print or save PDF
          </Button>
        </div>
        {previewDoc ? (
          <div className="qe-preview">
            <ProposalDocument document={previewDoc} />
          </div>
        ) : pubs.isLoading ? (
          <Loading rows={4} />
        ) : (
          <Banner kind="warn">The preview appears once the proposal has no validation issues.</Banner>
        )}
      </div>

      <Dialog
        open={confirmPresent}
        onOpenChange={(o) => !busy && setConfirmPresent(o)}
        title="Mark this proposal as presented?"
        description="Records that you presented it — nothing is sent to the client."
        footer={
          <>
            <Button onClick={() => setConfirmPresent(false)} disabled={!!busy}>
              Cancel
            </Button>
            <Button variant="primary" disabled={preventPresentation || presentBlockers.length > 0 || !current} pending={busy === 'present'} onClick={() => void doPublish('present')}>
              Mark presented
            </Button>
          </>
        }
      >
        <ul className="qe-issues small">
          <li>A fixed snapshot of the saved proposal is preserved (or the identical existing one reused).</li>
          <li>The proposal becomes Presented and its commercial content locks until you reopen it.</li>
          <li>The opportunity moves to the Proposal stage.</li>
          <li>ProTech OS does not email, share or publish anything.</li>
        </ul>
      </Dialog>

      <ApprovalDialog
        open={approvalOpen && !engineeringHold}
        onOpenChange={setApprovalOpen}
        publications={publications}
        currentFingerprint={current?.fingerprint ?? null}
        defaultApprover={client?.contact || client?.name || ''}
        onDone={async () => {
          await refresh();
          toast.show({ kind: 'success', message: 'Offline approval recorded. The proposal is now Accepted.' });
        }}
      />

      {compare && <CompareDialog a={compare.a} b={compare.b} onClose={() => setCompare(null)} />}
    </div>
  );
}

function ApprovalDialog({
  open,
  onOpenChange,
  publications,
  currentFingerprint,
  defaultApprover,
  onDone,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  publications: PublicationSummary[];
  currentFingerprint: string | null;
  defaultApprover: string;
  onDone: () => Promise<void>;
}) {
  const eligible = publications.filter((p) => p.fingerprint === currentFingerprint);
  const [pubId, setPubId] = useState<string>('');
  const [approver, setApprover] = useState('');
  const [note, setNote] = useState('');
  const [ack, setAck] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const selected = publications.find((p) => p.id === (pubId || eligible[0]?.id));

  const reset = () => {
    setPubId('');
    setApprover(defaultApprover);
    setNote('');
    setAck(false);
    setError(null);
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        if (pending) return;
        if (o) reset();
        onOpenChange(o);
      }}
      wide
      title="Record offline approval"
      description="Use this only after the client has approved the proposal outside ProTech OS (in person, by phone, by email)."
      footer={
        <>
          <Button onClick={() => onOpenChange(false)} disabled={pending}>
            Cancel
          </Button>
          <Button
            variant="primary"
            pending={pending}
            disabled={!selected || selected.fingerprint !== currentFingerprint || !approver.trim() || !note.trim() || !ack}
            onClick={async () => {
              if (!selected) return;
              setPending(true);
              setError(null);
              try {
                await acceptProposal(selected.id, { expectedFingerprint: selected.fingerprint, approverName: approver.trim(), note: note.trim(), acknowledgeOffline: true });
                onOpenChange(false);
                await onDone();
              } catch (e) {
                setError(e);
              } finally {
                setPending(false);
              }
            }}
          >
            Record approval
          </Button>
        </>
      }
    >
      <div className="stack">
        <fieldset className="qe-fieldset">
          <legend className="field-label">Approved snapshot</legend>
          {publications.length === 0 && <p className="small muted">No snapshots exist yet.</p>}
          {publications.map((p) => {
            const ok = p.fingerprint === currentFingerprint;
            return (
              <label key={p.id} className={`qe-radio ${ok ? '' : 'is-disabled'}`}>
                <input type="radio" name="approved-snapshot" value={p.id} disabled={!ok} checked={selected?.id === p.id} onChange={() => setPubId(p.id)} />
                <span>
                  <strong className="small">{formatInstant(p.createdAt)}</strong> · <span className="money small">{formatCents(p.totalCents)}</span>{' '}
                  <span className="mono xs muted">{shortFingerprint(p.fingerprint)}</span>
                  <span className="xs muted" style={{ display: 'block' }}>
                    {ok ? 'Exactly matches the current saved proposal, company and client details.' : 'Does not match the current saved proposal — cannot be approved.'}
                  </span>
                </span>
              </label>
            );
          })}
        </fieldset>
        <Field label="Who approved it (as reported to you)">
          {(p) => <Input {...p} value={approver} maxLength={180} onChange={(e) => setApprover(e.target.value)} placeholder="Client's full name" />}
        </Field>
        <Field label="How and when the approval was received">
          {(p) => <Textarea {...p} rows={3} value={note} maxLength={3000} onChange={(e) => setNote(e.target.value)} placeholder="e.g. Approved by phone on Nov 18 after walkthrough; confirmed by email." />}
        </Field>
        <Checkbox
          label="This records approval already received outside ProTech OS. It is not an electronic signature."
          checked={ack}
          onChange={(e) => setAck(e.target.checked)}
        />
        {!!error && (
          <Banner kind="danger">
            {errorMessage(error)}
            {error instanceof ApiError && (error.code === 'snapshot_stale' || error.code === 'fingerprint_mismatch') && (
              <div className="xs">Preserve a snapshot of the current saved proposal, then try again.</div>
            )}
            <IssueList error={error} />
          </Banner>
        )}
      </div>
    </Dialog>
  );
}

export function CompareDialog({ a, b, onClose }: { a: string; b: string; onClose: () => void }) {
  const [qa, qb] = useQueries({
    queries: [a, b].map((id) => ({ queryKey: publicationKey(id), queryFn: ({ signal }: { signal: AbortSignal }) => fetchPublication(id, signal), staleTime: Infinity })),
  });
  const result = qa.data && qb.data ? compareDocuments(qa.data.document, qb.data.document) : null;
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title="Compare snapshots" description="Sections that differ between the earlier and later fixed snapshot.">
      {qa.isError || qb.isError ? (
        <ErrorState error={qa.error ?? qb.error} />
      ) : !result || !qa.data || !qb.data ? (
        <Loading rows={2} />
      ) : (
        <div className="stack">
          <div className="grid-2 small">
            <div>
              <div className="eyebrow">Earlier</div>
              {formatInstant(qa.data.createdAt)}
              <div className="money">{formatCents(qa.data.totalCents)}</div>
            </div>
            <div>
              <div className="eyebrow">Later</div>
              {formatInstant(qb.data.createdAt)}
              <div className="money">{formatCents(qb.data.totalCents)}</div>
            </div>
          </div>
          <div className={`qe-delta ${result.totalDeltaCents > 0 ? 'up' : result.totalDeltaCents < 0 ? 'down' : ''}`}>
            Total change: <strong className="money">{result.totalDeltaCents === 0 ? 'no change' : `${result.totalDeltaCents > 0 ? '+' : '−'}${formatCents(Math.abs(result.totalDeltaCents))}`}</strong>
          </div>
          {result.changed.length === 0 ? (
            <p className="small muted">The two snapshots are identical.</p>
          ) : (
            <div>
              <div className="field-label">Changed sections</div>
              <div className="row" style={{ marginTop: 6 }}>
                {result.changed.map((s) => (
                  <Badge key={s} tone="signal" plain>
                    {SECTION_LABELS[s]}
                  </Badge>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </Dialog>
  );
}
