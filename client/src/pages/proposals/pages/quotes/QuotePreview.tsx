import { useQuery } from '@tanstack/react-query';
import { Lock } from 'lucide-react';
import { useParams, useSearchParams } from 'react-router';
import { PresentButton, presentationSearch } from '../../components/proposal/PresentButton';
import { ScrollingPresentation } from '../../components/proposal/ScrollingPresentation';
import { DocFrame } from '../../components/proposal/DocFrame';
import { ProposalDocument } from '../../components/proposal/ProposalDocument';
import { fetchPublications, publicationsKey } from '../../components/proposal/api';
import { Banner, ErrorState, Loading } from '../../components/ui';

/** Owner-only live preview of the SAVED proposal (never unsaved browser edits). */
export default function QuotePreview() {
  const { quoteId = '' } = useParams();
  const [search, setSearch] = useSearchParams();
  const q = useQuery({ queryKey: publicationsKey(quoteId), queryFn: ({ signal }) => fetchPublications(quoteId, signal) });
  const current = q.data?.current;
  const doc = current ? { ...current.document, allowances: current.allowances } : null;
  const exit = () => setSearch({}, { replace: true });
  if (doc && search.get('present') === 'scroll') {
    return <ScrollingPresentation doc={doc} onExit={exit}
      onSlides={() => setSearch(presentationSearch('slides'), { replace: true })} />;
  }
  if (doc && search.get('present') === '1') {
    return <ProposalDocument document={doc} presenting onExitPresentation={exit} />;
  }
  return (
    <DocFrame
      backTo={`/quotes/${quoteId}`}
      backLabel="Back to editor"
      document={doc}
      actions={doc && <PresentButton onPresent={format => setSearch(presentationSearch(format), { replace: true })} />}
      label={
        <span className="row" style={{ gap: 6 }}>
          <Lock size={14} aria-hidden /> Private preview · Saved proposal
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
              Unsaved edits are excluded. This preview hasn’t been sent or saved as a snapshot.
            </Banner>
          </div>
          <ProposalDocument document={doc} />
        </>
      )}
    </DocFrame>
  );
}
