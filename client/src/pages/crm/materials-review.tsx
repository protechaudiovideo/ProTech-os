import { useState } from 'react';
import { Link } from 'wouter';
import type { MaterialsLinkReview } from '@shared/job-links';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';

const guidance = {
  held: 'The matching list is on hold. Check with the office before planning a purchase.',
  closed: 'The matching list is closed. Ask the office to check the project status before creating another list.',
  ambiguous: 'More than one record uses this project number. Ask the office to check the original job and site.',
  conflict: 'The records disagree. Ask the office to check the project number, client and site before linking a list.',
};

export function MaterialsReview({ review, refresh }: {
  review?: MaterialsLinkReview;
  refresh: () => Promise<MaterialsLinkReview | undefined>;
}) {
  const [checking, setChecking] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const [notice, setNotice] = useState('');
  const compare = async () => {
    if (checking || review?.kind !== 'review') return;
    setChecking(true);
    setNotice('');
    try {
      const current = await refresh();
      if (current?.kind === 'review' && current.listId === review.listId) setSelected(current.listId);
      else setNotice('The list changed. Check the current details.');
    } catch {
      setNotice('The list could not be checked. Try again.');
    } finally { setChecking(false); }
  };

  return (
    <div className="space-y-2 p-4 text-body text-ink" data-testid="materials-link-review">
      <p>No materials list is linked to this job yet.</p>
      {review && review.kind !== 'review' && <p className="text-small text-ink-muted">{guidance[review.kind]}</p>}
      {notice && <p role="status" className="text-small text-ink-muted">{notice}</p>}
      {review?.kind === 'review' && (
        <>
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line pt-3">
            <p className="min-w-0 flex-1 basis-44 text-small text-ink-muted">
              A list with the same project number has {review.entries} {review.entries === 1 ? 'entry' : 'entries'}. Check it before creating another.
            </p>
            <Button variant="secondary" size="action" className="!min-h-11" onClick={compare} disabled={checking}>
              {checking ? 'Checking…' : 'Review list'}
            </Button>
          </div>
          <Dialog open={selected === review.listId} onOpenChange={open => { if (!open) setSelected(null); }}>
            <DialogContent className="max-w-md" data-testid="materials-link-dialog">
              <DialogHeader>
                <DialogTitle>Review materials list</DialogTitle>
                <DialogDescription>The job and list share the same D-Tools record.</DialogDescription>
              </DialogHeader>
              <dl className="min-w-0 divide-y divide-line text-body [overflow-wrap:anywhere]">
                <div className="pb-3">
                  <dt className="text-small text-ink-muted">Project</dt>
                  <dd className="font-semibold">{review.name}</dd>
                  <dd className="text-small text-ink-muted">{review.number} · {review.entries} {review.entries === 1 ? 'entry' : 'entries'}</dd>
                </div>
                <div className="pt-3">
                  <dt className="text-small text-ink-muted">Installation site</dt>
                  <dd>{review.address || 'Check the site with the office.'}</dd>
                  <dd className="text-small text-ink-muted">
                    {review.site === 'matches' ? 'The address matches the list.' : 'Confirm the address on both records.'}
                  </dd>
                </div>
              </dl>
              <p className="text-small text-ink-muted">Check the equipment against the signed scope. An admin or Clients manager can link the list in Projects. Until then it stays separate.</p>
              <DialogFooter>
                <Button variant="secondary" size="action" className="!min-h-11" onClick={() => setSelected(null)}>Close</Button>
                <Button asChild size="action" className="!min-h-11">
                  <Link href={'/jobs/projects/' + encodeURIComponent(review.listId)}>Open materials list</Link>
                </Button>
              </DialogFooter>
            </DialogContent>
          </Dialog>
        </>
      )}
    </div>
  );
}
