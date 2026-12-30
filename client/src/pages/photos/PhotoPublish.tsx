import { useId, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'wouter';
import { atLeast } from '@shared/modules';
import type { PhotoView } from '@shared/photos';
import { PROJECT_NOTE_MAX_BODY, type ProjectNote, type ProjectNoteDestination } from '@shared/projects/project-notes';
import { Button } from '@/components/ui/button';
import { ChoiceField } from '@/components/ui/choice-field';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { FieldStack } from '@/components/ui/field-stack';
import { Label } from '@/components/ui/label';
import { LayoutRow, LayoutStack } from '@/components/ui/layout-stack';
import { OverlayLayersProvider } from '@/components/ui/overlay-layers';
import { Textarea } from '@/components/ui/textarea';
import { ToastAction } from '@/components/ui/toast';
import { useAuth } from '@/hooks/use-auth';
import { useToast } from '@/hooks/use-toast';
import { get, post } from '@/lib/api';
import { errText } from './data';
import { retry, useUploadQueue } from './queue';

export function useCanPublishPhoto() {
  const { user } = useAuth();
  return atLeast(user?.access.projects ?? 'none', 'edit');
}

// Keep the queue independent of the note. Closing this step never discards an offline
// capture or publishes a note when the connection returns.
function UploadPending({ id, close }: { id: string; close: () => void }) {
  const queued = useUploadQueue().find(item => item.id === id);
  return <>
    <DialogDescription role="status">{queued?.error || 'Saving to project photos…'}</DialogDescription>
    <p className="text-small text-ink-muted">You can close this and publish from Photos after the upload finishes.</p>
    <DialogFooter layout="compact">
      <Button variant="secondary" onClick={close}>Close</Button>
      {queued?.error && <Button onClick={() => retry(id)}>Retry upload</Button>}
    </DialogFooter>
  </>;
}

export function PhotoPublish({ photo, onClose, fromCamera = false }: {
  photo: PhotoView | string; onClose: () => void; fromCamera?: boolean;
}) {
  const title = useRef<HTMLHeadingElement>(null);
  const [busy, setBusy] = useState(false);
  const close = () => { if (!busy) onClose(); };
  return (
    <OverlayLayersProvider layers={{ overlay: 'z-[160]', dialog: 'z-[161]', menu: 'z-[162]', fitVisualViewport: true }}>
      <Dialog open onOpenChange={open => { if (!open) close(); }}>
        <DialogContent className="max-w-sm" inset="compact" data-testid="photo-publish-dialog"
          onOpenAutoFocus={e => { e.preventDefault(); title.current?.focus(); }}>
          <DialogHeader><DialogTitle ref={title} tabIndex={-1}>Publish to project notes</DialogTitle></DialogHeader>
          {typeof photo === 'string'
            ? <UploadPending id={photo} close={close} />
            : <Review key={photo.id} photo={photo} initialBody={fromCamera ? photo.caption ?? '' : ''}
              busy={busy} setBusy={setBusy} close={onClose} />}
        </DialogContent>
      </Dialog>
    </OverlayLayersProvider>
  );
}

function Review({ photo, initialBody, busy, setBusy, close }: {
  photo: PhotoView; initialBody: string; busy: boolean; setBusy: (value: boolean) => void; close: () => void;
}) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const input = useId();
  const [selected, setSelected] = useState('');
  const [body, setBody] = useState(initialBody);
  const [error, setError] = useState('');
  const last = useRef<{ projectId: string; body: string; requestId: string } | null>(null);
  const url = '/api/project-notes/destinations?photoId=' + encodeURIComponent(photo.id);
  const dest = useQuery({ queryKey: [url], queryFn: () => get<{ data: ProjectNoteDestination[] }>(url),
    staleTime: 0, retry: false, refetchOnWindowFocus: false });
  const choices = dest.data?.data ?? [];
  const project = choices.length === 1 ? choices[0] : choices.find(d => d.projectId === selected);

  async function publish() {
    if (busy || !project || dest.isFetching || dest.isError) return;
    setBusy(true);
    setError('');
    try {
      const projectId = project.projectId;
      // A lost response can be retried safely, while an edited draft is a different request.
      if (last.current?.projectId !== projectId || last.current.body !== body.trim()) {
        last.current = { projectId, body: body.trim(), requestId: crypto.randomUUID() };
      }
      const note = await post<ProjectNote>('/api/project-notes', { ...last.current, photoIds: [photo.id] });
      void qc.invalidateQueries({ predicate: q => String(q.queryKey[0]).startsWith('/api/project-notes') });
      close();
      toast({
        title: 'Published to project notes',
        description: new Date(note.createdAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }),
        action: <ToastAction asChild altText="Open project notes"><Link href={'~/jobs/projects/' + encodeURIComponent(note.projectId) + '?notes=1'}>View notes</Link></ToastAction>,
      });
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(false);
    }
  }

  return <>
    <LayoutRow wrap={false} space="group">
      <img src={photo.urls.annotated ?? photo.urls.display} alt={photo.hasMarkup ? 'Saved markup' : 'Saved photo'}
        className="h-20 w-24 shrink-0 rounded-surface bg-surface-sunk object-contain" />
      <LayoutStack space="tight">
        {choices.length === 1 && <p className="text-body-strong break-words">{project?.projectName}</p>}
        <DialogDescription className="break-words">
          {photo.jobName}
          <span className="block">{photo.hasMarkup ? 'Markup saved' : 'Photo saved'}</span>
        </DialogDescription>
      </LayoutStack>
    </LayoutRow>
    {dest.isPending ? <p role="status" className="text-small">Checking project…</p> :
      dest.isError || !choices.length ? (
        <LayoutStack space="related">
          <p role="alert" className="text-control">
            {dest.isError ? errText(dest.error) : 'No project is linked to this job. Link the job in Projects, then try again.'}
          </p>
          <Button variant="secondary" className="self-start" disabled={dest.isFetching} onClick={() => void dest.refetch()}>Try again</Button>
        </LayoutStack>
      ) : <>
        {choices.length > 1 && <FieldStack>
          <Label htmlFor={input + '-project'}>Project</Label>
          <ChoiceField id={input + '-project'} value={selected} disabled={busy}
            onChange={e => { setSelected(e.target.value); setError(''); }}>
            <option value="" disabled>Choose a project</option>
            {choices.map(d => <option key={d.projectId} value={d.projectId}>{d.projectName}</option>)}
          </ChoiceField>
        </FieldStack>}
        <FieldStack>
          <Label htmlFor={input}>Comment (optional)</Label>
          <Textarea id={input} data-testid="photo-publish-comment" value={body} maxLength={PROJECT_NOTE_MAX_BODY}
            onChange={e => { setBody(e.target.value); setError(''); }} disabled={busy} rows={3}
            placeholder="What should the team know?" />
        </FieldStack>
        {error && <p role="alert" className="text-small text-danger">{error}</p>}
      </>}
    <DialogFooter layout="compact">
      <Button variant="secondary" disabled={busy} onClick={close}>Cancel</Button>
      <Button onClick={publish} disabled={!project || dest.isFetching || dest.isError || busy}
        data-testid="photo-publish-confirm">{busy ? 'Publishing…' : 'Publish'}</Button>
    </DialogFooter>
  </>;
}
