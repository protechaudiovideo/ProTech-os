import { useQuery } from '@tanstack/react-query';
import { Lock } from 'lucide-react';
import { Link, useParams, useSearchParams } from 'react-router';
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
  const q = useQuery({ queryKey: publicationsKey(quoteId), queryFn: ({ signal }) => fetchPublications(quoteId, signal),
    refetchOnMount: 'always', gcTime: 0 });
  const presenting = ['1', 'scroll'].includes(search.get('present') ?? '');
  const hold = q.data?.engineeringHold;
  const estimate = q.data?.estimateReview;
  const held = hold || estimate === 'required' || estimate === 'pending';
  const check = async (format: Parameters<typeof presentationSearch>[0]) => {
    const latest = await q.refetch();
    if (!latest.isError) setSearch(presentationSearch(format), { replace: true });
  };
  const current = q.data?.current;
  const doc = current ? { ...current.document, allowances: current.allowances } : null;
  const exit = () => setSearch({}, { replace: true });
  if (presenting && q.isFetching && !q.isFetchedAfterMount) return <Loading label="Checking the saved design…" />;
  if (doc && !q.isError && !held && search.get('present') === 'scroll') {
    return <ScrollingPresentation doc={doc} onExit={exit}
      onSlides={() => setSearch(presentationSearch('slides'), { replace: true })} />;
  }
  if (doc && !q.isError && !held && search.get('present') === '1') {
    return <ProposalDocument document={doc} presenting onExitPresentation={exit} />;
  }
  return (
    <DocFrame
      backTo={`/quotes/${quoteId}`}
      backLabel="Back to editor"
      document={presenting || q.isError ? null : doc}
      actions={doc && !presenting && <PresentButton disabled={!!held || q.isFetching || q.isError} onPresent={check} />}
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
            {held ? (
              <Banner kind="danger" title="Presentation on hold">
                {hold ? <Link to={'/quotes/' + quoteId + '?tab=engineering'}>Open Engineering to resolve the equipment or test hold.</Link>
                  : <Link to={'/quotes/' + quoteId + '?tab=review'}>
                    {q.data?.confirmExistingHome
                      ? 'Confirm an existing home in Review.'
                      : 'Open Review to resolve the incomplete estimate.'}
                  </Link>}
              </Banner>
            ) : <Banner kind="info">
              Unsaved edits are excluded. This preview hasn’t been sent or saved as a snapshot.
            </Banner>}
          </div>
          {!presenting && <ProposalDocument document={doc} />}
        </>
      )}
    </DocFrame>
  );
}
