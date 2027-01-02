import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Bug, Maximize2, ShieldCheck } from 'lucide-react';
import type { FeedbackBug } from '@shared/feedback';
import { ApiError, post } from '@/lib/api';
import { GroupSection } from '@/components/ds/list';
import { StatusBadge } from '@/components/ds/status-badge';
import { Button } from '@/components/ui/button';
import { rowPad } from '@/components/ui/collection-styles';
import { LayoutRow, LayoutStack } from '@/components/ui/layout-stack';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog';

const labels = {
  held: 'Owner review',
  queued: 'Queued',
  assessing: 'Assessing',
  assessed: 'Assessed',
  blocked: 'Needs attention',
};

export function BugStatus({ bug }: { bug: FeedbackBug }) {
  return <StatusBadge dot={false} density="compact" tone={bug.status === 'held' || bug.status === 'blocked' ? 'warn' : 'info'}>
    <Bug aria-hidden className="size-3" /> Bug · {labels[bug.status]}
  </StatusBadge>;
}

export function BugDetail({ bug, endpoint }: { bug: FeedbackBug; endpoint: string }) {
  const cache = useQueryClient();
  const [image, setImage] = useState<'waiting' | 'loaded' | 'failed'>('waiting');
  const [attempt, setAttempt] = useState(0);
  const url = endpoint + '/screenshot';
  const queue = useMutation({
    networkMode: 'always',
    retry: false,
    mutationFn: () => post(endpoint + '/assess', {}),
    onSuccess: async () => {
      await cache.invalidateQueries({ queryKey: [endpoint] });
      void cache.invalidateQueries({ queryKey: ['/api/admin/feedback'] });
    },
  });
  return <GroupSection title="Details" bodyClassName={rowPad} testId="bug-detail">
    <LayoutStack space="related">
      <LayoutRow>
        <BugStatus bug={bug} />
        <span className="text-small text-ink-muted [overflow-wrap:anywhere]">
          {bug.page} · {bug.width} × {bug.height}
          {bug.revision && <> · Build {bug.revision.slice(0, 10)}</>}
        </span>
      </LayoutRow>
      {bug.canView && bug.hasScreenshot && (image === 'failed' ? <LayoutRow>
        <p role="alert" className="text-small text-danger">Couldn’t open the screenshot.</p>
        <Button size="inline" variant="link" onClick={() => { setImage('waiting'); setAttempt(attempt + 1); }}>Retry</Button>
      </LayoutRow> : <Dialog>
        <DialogTrigger asChild>
          <Button surface="thumbnail" data-testid="bug-screenshot" data-bug-mask="" aria-label="Enlarge screenshot" className="flex justify-center">
            <img key={attempt} src={url} alt="Screenshot attached to bug report" className="max-h-56 w-full bg-surface-sunk object-contain"
              onError={() => setImage('failed')} onLoad={() => setImage('loaded')} />
            <span className="absolute right-2 top-2 rounded-pill bg-surface p-1 text-ink"><Maximize2 className="size-icon" /></span>
          </Button>
        </DialogTrigger>
        <DialogContent className="max-w-6xl" viewport="dynamic">
          <DialogHeader>
            <DialogTitle>Screenshot</DialogTitle>
            <DialogDescription>Only the reporter and Ben can view this attachment.</DialogDescription>
          </DialogHeader>
          <img src={url} alt="Screenshot from the reporter" className="mx-auto max-w-full object-contain" />
        </DialogContent>
      </Dialog>)}
      {bug.hasScreenshot && !bug.canView && <p className="text-small text-ink-muted">The screenshot is private to the reporter and Ben.</p>}
      {bug.canAssess && <>
        <p className="text-small text-ink-muted">
          Check for private details before sharing {bug.hasScreenshot ? 'this report and screenshot' : 'this report'} with Codex.
          You’ll approve any code changes separately.
        </p>
        <LayoutRow>
          <Button size="sm" variant="secondary" disabled={queue.isPending || (bug.hasScreenshot && image !== 'loaded')}
            onClick={() => queue.mutate()} data-testid="bug-assess"><ShieldCheck />{queue.isPending ? 'Sending…' : 'Allow Codex assessment'}</Button>
          {queue.isError && <p role="alert" className="text-small text-danger">
            {queue.error instanceof ApiError ? queue.error.message : 'Couldn’t request an assessment. Please try again.'}
          </p>}
        </LayoutRow>
      </>}
      {bug.assessment && <LayoutStack space="tight" data-bug-mask="">
        <h3 className="text-row font-semibold">Private Codex assessment</h3>
        <p className="whitespace-pre-wrap text-body [overflow-wrap:anywhere]">{bug.assessment}</p>
      </LayoutStack>}
    </LayoutStack>
  </GroupSection>;
}
