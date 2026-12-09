import { useQuery } from '@tanstack/react-query';
import { Lock } from 'lucide-react';
import { useParams } from 'react-router';
import { DocFrame } from '../../components/proposal/DocFrame';
import { ProposalDocument } from '../../components/proposal/ProposalDocument';
import { fetchPublications, publicationsKey } from '../../components/proposal/api';
import { Banner, ErrorState, Loading } from '../../components/ui';

/** Owner-only live preview of the SAVED proposal (never unsaved browser edits). */
export default function QuotePreview() {
  const { quoteId = '' } = useParams();
  const q = useQuery({ queryKey: publicationsKey(quoteId), queryFn: ({ signal }) => fetchPublications(quoteId, signal) });
  const doc = q.data?.current?.document ?? null;
  return (
    <DocFrame
      backTo={`/quotes/${quoteId}`}
      backLabel="Back to editor"
      document={doc}
      label={
        <span className="row" style={{ gap: 6 }}>
          <Lock size={14} aria-hidden /> Live preview of the saved proposal — private owner view
        </span>
      }
    >
      {q.isLoading ? (
        <div className="card card-pad">
          <Loading rows={6} />
        </div>
      ) : q.isError ? (
        <div className="card">
          <ErrorState error={q.error} onRetry={() => q.refetch()} />
        </div>
      ) : !doc ? (
        <Banner kind="danger" title="This proposal cannot be previewed yet">
          {q.data?.currentError ?? 'Fix the validation issues in the editor and save.'}
        </Banner>
      ) : (
        <>
          <div className="docframe-notes no-print">
            <Banner kind="info">
              This is how the saved proposal reads today. It is not a fixed snapshot and nothing has been sent to the client. Unsaved edits in the editor are not shown.
            </Banner>
          </div>
          <ProposalDocument document={doc} />
        </>
      )}
    </DocFrame>
  );
}
