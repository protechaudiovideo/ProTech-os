import { useQuery } from '@tanstack/react-query';
import { BadgeCheck, Download, FileText, Lock } from 'lucide-react';
import { useState } from 'react';
import { Link, useParams } from 'react-router';
import { formatInstant } from '@shared/proposals/dates';
import { MilestonePayPanel } from '../../components/payments/MilestonePayPanel';
import { DocFrame } from '../../components/proposal/DocFrame';
import { ProposalDocument } from '../../components/proposal/ProposalDocument';
import { fetchPublication, publicationKey, shortFingerprint } from '../../components/proposal/api';
import { ButtonLink, Banner, Button, ErrorState, Loading, useToast } from '../../components/ui';
import { downloadFromApi, errorMessage } from '../../lib/api';

/** Owner-authenticated presentation of one immutable, fixed proposal snapshot. Not a public link. */
export default function PublicationView() {
  const { publicationId = '' } = useParams();
  const toast = useToast();
  const [downloading, setDownloading] = useState(false);
  const q = useQuery({ queryKey: publicationKey(publicationId), queryFn: ({ signal }) => fetchPublication(publicationId, signal) });
  const p = q.data;
  const acceptance = p?.events.find((e) => e.kind === 'offline_acceptance' || e.kind === 'signed_acceptance');

  const notice = p ? (
    acceptance ? (
      <div className="pdoc-approval" role="note">
        <BadgeCheck aria-hidden />
        <div>
          {acceptance.kind === 'signed_acceptance' ? (
            <>
              <strong>Accepted and signed by {acceptance.approverName}</strong>
              <div>Signed electronically with ProTech Sign on {formatInstant(acceptance.createdAt)} from the client's private page.</div>
            </>
          ) : (
            <>
              <strong>Approval reported by {acceptance.approverName}</strong>
              <div>
                Recorded by {acceptance.recordedBy} on {formatInstant(acceptance.createdAt)}. This records approval received outside ProTech OS; it is not an electronic signature.
              </div>
            </>
          )}
          {acceptance.note && <div className="prewrap">Note: {acceptance.note}</div>}
        </div>
      </div>
    ) : null
  ) : null;

  return (
    <DocFrame
      backTo={p ? `/quotes/${p.quoteId}` : '/quotes'}
      backLabel="Back to proposal"
      document={p?.document ?? null}
      label={
        p ? (
          <span className="row" style={{ gap: 6 }}>
            <Lock size={14} aria-hidden />
            <span className="min-w-0">
              Fixed snapshot of <span className="inline-block max-w-full">{p.quoteNumber} v{p.quoteVersion}</span> · captured {formatInstant(p.createdAt)}
            </span>
          </span>
        ) : (
          'Fixed proposal snapshot'
        )
      }
      actions={
        p && (
          <details style={{minWidth:0}}>
            <summary className="cursor-pointer py-2 text-sm">Audit details</summary>
            <span className="mono block xs" title={p.fingerprint}>{shortFingerprint(p.fingerprint)}</span>
          <Button
            size="s"
            icon={<Download aria-hidden />}
            pending={downloading}
            onClick={async () => {
              setDownloading(true);
              try {
                await downloadFromApi(`/api/proposals/${encodeURIComponent(p.id)}/receipt`, `fieldline-${p.quoteNumber}-audit.json`);
              } catch (e) {
                toast.show({ kind: 'error', message: errorMessage(e) });
              } finally {
                setDownloading(false);
              }
            }}
          >
            Audit receipt (JSON)
          </Button>
          </details>
        )
      }
    >
      {q.isLoading ? (
        <div className="card card-pad">
          <Loading rows={6} />
        </div>
      ) : q.isError || !p ? (
        <div className="card">
          <ErrorState error={q.error} onRetry={() => q.refetch()} title="This snapshot could not be loaded" />
        </div>
      ) : (
        <>
          <div className="docframe-notes no-print">
            <Banner kind="info" title="Private staff preview">
              {p.delivery.explanation}
            </Banner>
            {!p.matchesCurrent && p.quoteStatus !== 'accepted' && (
              <Banner kind="warn" title="The saved proposal has changed since this snapshot">
                This snapshot is preserved exactly as captured. To record approval, capture and present the current version from the editor.
              </Banner>
            )}
            {p.quoteStatus === 'presented' && p.matchesCurrent && !acceptance && (
              <Banner
                kind="success"
                title="Current presented version"
                action={
                  p.canAccept && <ButtonLink size="s"><Link to={`/quotes/${p.quoteId}?tab=review`}>
                    <FileText aria-hidden /> Record offline approval
                  </Link></ButtonLink>
                }
              >
                Awaiting the client’s decision. Ben records any offline approval against this exact snapshot.
              </Banner>
            )}
          </div>
          <ProposalDocument document={p.document} notice={notice} paymentSlot={p.projectId ? <MilestonePayPanel projectId={p.projectId} /> : undefined} />
        </>
      )}
    </DocFrame>
  );
}
