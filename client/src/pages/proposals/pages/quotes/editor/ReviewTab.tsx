import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import { Copy, CheckCircle2, Eye, FileCheck2, GitCompare, Presentation, ExternalLink, Printer } from 'lucide-react';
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
  type PublicationSummary,
} from '../../../components/proposal/api';
import { ButtonLink, Badge, Banner, Button, Checkbox, Dialog, ErrorState, Field, Input, Loading, Textarea, useToast, IssueList } from '../../../components/ui';
import { ApiError, errorMessage } from '../../../lib/api';
import { WORKSPACE_KEY } from '../../../lib/workspace';
import { useCanConsult } from '../../consultations/api';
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
    refetchOnMount: 'always',
    refetchOnWindowFocus: (query) => query.state.data?.estimateReview === 'pending',
  });
  const canEdit = useCanConsult();
  const [reviewError, setReviewError] = useState<string | null>(null);
  const [reviewMessage, setReviewMessage] = useState<string | null>(null);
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
  const confirmHome = pubs.data?.confirmExistingHome;
  const termsPath = '/quotes/' + quote.id + '?tab=terms';
  const engineeringPath = '/quotes/' + quote.id + '?tab=engineering';
  const preventPresentation = !!draft.pendingProducts?.length || !!engineeringHold || pubs.isError || pubs.isFetching || estimate === 'pending' || estimate === 'required';
  const previewDoc = dirty || !current ? localDoc : { ...current.document, allowances: current.allowances };
  const publications = pubs.data?.publications ?? [];
  const matching = publications.find((p) => current && p.fingerprint === current.fingerprint);

  const refresh = async () => {
    await Promise.all([qc.invalidateQueries({ queryKey: publicationsKey(quote.id) }), qc.invalidateQueries({ queryKey: WORKSPACE_KEY })]);
  };

  const checkReview = async () => {
    setReviewMessage(null);
    const result = await pubs.refetch();
    if (result.isSuccess && result.data.estimateReview === 'pending') {
      setReviewMessage(result.data.confirmExistingHome ? 'Still waiting for home confirmation.' : 'Still waiting for a proposal manager.');
    }
  };

  const requestReview = async () => {
    if (!current || !pubs.data || estimate !== 'required' || busy || dirty) return;
    setBusy('review');
    setReviewError(null);
    setReviewMessage(null);
    try {
      // Re-read even when a manager or another tab got there first. Never
      // claim a request is pending until we see the open Inbox decision.
      await requestManagerReview({ quoteId: quote.id, expectedFingerprint: current.fingerprint, revision: pubs.data.revision });
      const fresh = await pubs.refetch();
      if (fresh.isSuccess && fresh.data.estimateReview === 'required') {
        setReviewError('No open request found for this version. Check Engineering and try again.');
      }
      if (fresh.isSuccess && !fresh.data.estimateReview) {
        setReviewMessage('This version no longer needs an estimate review.');
      }
    } catch (e) {
      setReviewError(errorMessage(e));
      await pubs.refetch();
    } finally {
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
              ? 'Private copy saved.'
              : 'You already have a copy of this version.',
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
  if (!current && !pubs.isLoading && !pubs.isError) blockers.push(pubs.data?.currentError ?? 'The saved proposal could not be prepared.');
  const unsaved = dirty || saving || validation.issues.length > 0 || !current || pubs.isError;
  const copyBlocked = unsaved || !!busy;
  const presentBlockers = [...blockers];
  if (status === 'open') {
    if (current && current.document.includedItemCount === 0) presentBlockers.push('Add at least one included line.');
    if (expired) presentBlockers.push(`The proposal expired on ${formatDateOnly(quote.expiresOn)} — update “Valid through”.`);
    if (opportunity && (opportunity.stage === 'won' || opportunity.stage === 'lost')) presentBlockers.push('The opportunity is closed.');
  }

  const showIssues = status === 'open' ? presentBlockers : blockers;
  const held = preventPresentation || unsaved || presentBlockers.length > 0;
  return (
    <div className="qe-review">
      <div className="card qe-review-side min-w-0">
        <div className="flex flex-col gap-2 p-3">
          <div className="row">
            {previewActions(preventPresentation)}
            {status !== 'accepted' && canEdit && (
              <div className="row">
                <Button size="s" title="Keep a private copy for comparison" icon={<Copy aria-hidden />} disabled={copyBlocked} pending={busy === 'capture'} onClick={() => void doPublish('capture')}>
                  Save a copy
                </Button>
                {ws.canRelease && status === 'open' && (
                  <Button size="s" variant="primary" icon={<Presentation aria-hidden />} disabled={held || !!busy} onClick={() => setConfirmPresent(true)}>
                    Mark as presented…
                  </Button>
                )}
                {ws.canRelease && status === 'presented' && (
                  <Button size="s" variant="primary" icon={<FileCheck2 aria-hidden />} disabled={preventPresentation || copyBlocked || !matching} onClick={() => setApprovalOpen(true)}>
                    Record offline approval…
                  </Button>
                )}
              </div>
            )}
          </div>
          {pubs.isError ? (
            <Banner kind="danger" title="Couldn’t verify the saved proposal">
              <Button size="s" onClick={() => void pubs.refetch()}>Try again</Button>
            </Banner>
          ) : dirty ? (
            <Banner kind="warn" title="Unsaved changes">
              <div className="row">
                Save this version to check its review status.
                <Button size="s" pending={saving} onClick={() => void onSave()}>Save changes</Button>
              </div>
            </Banner>
          ) : engineeringHold ? (
            <Banner kind="warn" title="Presentation on hold">
              {canEdit ? <Link to={'/quotes/' + quote.id + '?tab=engineering'}>Review the saved design in Engineering</Link>
                : 'A proposal editor must check the saved design.'}
            </Banner>
          ) : estimate === 'required' ? (
            <>
              <div className="small">
                {confirmHome ? (
                  <>
                    {canEdit ? 'Standard terms assume an existing home.' : 'A manager must confirm this is an existing home.'}
                    {canEdit && (
                      <div>
                        <Link to={termsPath}>New build? Edit schedule</Link> · <Link to={engineeringPath}>Engineering</Link>
                      </div>
                    )}
                  </>
                ) : (
                  <>
                    A manager needs to review this estimate before you present it.
                    {canEdit && <> <Link to={engineeringPath}>View engineering checks</Link></>}
                  </>
                )}
              </div>
              {canEdit && (
                <Button size="s" variant="primary" disabled={!current || pubs.isFetching || !!busy} pending={busy === 'review'} onClick={() => void requestReview()}>
                  {busy === 'review' ? 'Requesting review…' : 'Request estimate review'}
                </Button>
              )}
              {reviewError && <Banner kind="danger">{reviewError}</Banner>}
            </>
          ) : estimate === 'pending' ? (
            <div role="status" className="small">
              <strong>Review requested in Inbox</strong>
              {confirmHome && canEdit && <> · <Link to={termsPath}>Edit terms</Link></>}
              <div>{reviewMessage ?? (confirmHome ? 'Awaiting existing home confirmation.' : 'Waiting for a proposal manager.')}</div>
              <div className="row mt-1">
                {pubs.data?.reviewInboxItemId && (
                  <ButtonLink size="s"><a href={'/inbox?item=' + pubs.data.reviewInboxItemId} target="_blank" rel="noopener noreferrer">
                    <ExternalLink aria-hidden /> Open review
                  </a></ButtonLink>
                )}
                <Button size="s" disabled={!!busy} pending={pubs.isFetching} onClick={() => void checkReview()}>
                  Check review status
                </Button>
              </div>
            </div>
          ) : estimate === 'reviewed' ? (
            <div role="status" className="row small"><CheckCircle2 size={16} aria-hidden />Estimate review complete</div>
          ) : reviewMessage ? <p role="status" className="small">{reviewMessage}</p> : null}
          {validation.issues.length > 0 && (
            <Banner kind="danger" title={validation.issues[0].message}>
              {validation.issues.length > 1 && <details>
                <summary className="cursor-pointer">{validation.issues.length - 1} more to fix</summary>
                <ul className="qe-issues">
                  {validation.issues.slice(1).map((i, n) => <li key={n}>{i.message}</li>)}
                </ul>
              </details>}
            </Banner>
          )}
          {status !== 'accepted' && (
            <>
              {!!showIssues.length && <ul className="qe-issues small muted">
                {showIssues.map((b) => <li key={b}>{b}</li>)}
              </ul>}
              {status === 'presented' && !matching && !dirty && <p className="small muted">Save a copy of this version before recording approval.</p>}
            </>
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
                    <div className="xs muted">Approval recorded outside ProTech Sign.</div>
                  </>
                )}
                {quote.acceptedPublicationId && (
                  <Link to={`/proposal/${quote.acceptedPublicationId}`} className="xs">
                    Open approved copy
                  </Link>
                )}
              </div>
            </div>
          )}
        </div>
        {publications.length > 0 && (
          <details className="border-t border-line">
            <summary className="cursor-pointer px-3 py-2 text-small font-semibold">
              <span>Saved copies</span> <span className="muted">({publications.length})</span>
            </summary>
            <p className="small muted px-3 pb-2">Each copy keeps the prices and text you saved. Saving a copy sends nothing.</p>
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
                        <span className="money">{formatCents(p.totalCents)}</span>
                        {acc && ` · ${acc.kind === 'signed_acceptance' ? 'signed' : 'reported'} by ${acc.approverName}`}
                      </div>
                    </div>
                    <div className="row" style={{ gap: 4 }}>
                      {prev && (
                        <Button size="s" variant="ghost" icon={<GitCompare aria-hidden />} onClick={() => setCompare({ a: prev.id, b: p.id })} aria-label={`Compare copy from ${formatInstant(p.createdAt)} with the previous one`}>
                          Compare
                        </Button>
                      )}
                      <ButtonLink variant="ghost" size="s"><Link to={`/proposal/${p.id}`} aria-label={`Open copy from ${formatInstant(p.createdAt)}`}>
                        <ExternalLink aria-hidden /> Open
                      </Link></ButtonLink>
                    </div>
                  </li>
                );
              })}
            </ul>
          </details>
        )}
      </div>

      <div className="qe-preview-wrap">
        <div className="row-between qe-preview-bar">
          <div className="row" style={{ gap: 6 }}>
            <Eye size={16} aria-hidden />
            <strong className="small">{dirty ? 'Unsaved preview' : 'Private preview'}</strong>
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
            <Button variant="primary" disabled={held} pending={busy === 'present'} onClick={() => void doPublish('present')}>
              Mark presented
            </Button>
          </>
        }
      >
        <ul className="qe-issues small">
          <li>You keep a copy of this exact version.</li>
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
        <RadioGroup name="approved-snapshot" aria-label="Approved copy" className="gap-1.5" value={selected?.id ?? ''} onValueChange={setPubId}>
          <span className="field-label">Approved copy</span>
          {publications.length === 0 && <p className="small muted">No copies saved yet.</p>}
          {publications.map((p) => {
            const ok = p.fingerprint === currentFingerprint;
            return (
              <label key={p.id} className={`qe-radio ${ok ? '' : 'is-disabled'}`}>
                <RadioGroupItem value={p.id} disabled={!ok} className="mt-0.5" />
                <span>
                  <strong className="small">{formatInstant(p.createdAt)}</strong> · <span className="money small">{formatCents(p.totalCents)}</span>{' '}
                  <span className="xs muted" style={{ display: 'block' }}>
                    {ok ? 'Exactly matches the current saved proposal, company and client details.' : 'Does not match the current saved proposal — cannot be approved.'}
                  </span>
                </span>
              </label>
            );
          })}
        </RadioGroup>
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
              <div className="xs">Save a copy of this version, then try again.</div>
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
    <Dialog open onOpenChange={(o) => !o && onClose()} title="Compare copies" description="Changes between the two saved copies.">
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
            <p className="small muted">These copies are identical.</p>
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
