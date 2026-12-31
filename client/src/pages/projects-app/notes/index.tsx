import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { QueryClientProvider, useInfiniteQuery } from '@tanstack/react-query';
import { MessageSquareText, Send } from 'lucide-react';
import { PROJECT_NOTE_MAX_BODY, type ProjectNote, type ProjectNotePage } from '@shared/projects/project-notes';
import type { PhotoView } from '@shared/photos';
import { EmptyState } from '@/components/ds/empty-state';
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { LayoutRow, LayoutStack } from '@/components/ui/layout-stack';
import { OverlayLayersProvider } from '@/components/ui/overlay-layers';
import { Textarea } from '@/components/ui/textarea';
import { useAuth } from '@/hooks/use-auth';
import { ApiError, del, get, post } from '@/lib/api';
import { queryClient } from '@/lib/queryClient';
import { usePhotoAccess, when } from '@/pages/photos/data';
import { AddPhotos, PendingPhotos, PhotoTile } from './photos';
import { NoteVoice, voiceUrl } from './voice';

const endpoint = '/api/project-notes';
type Props = { projectId: string; projectName: string; jobId: string | null; onClose: () => void };

export function ProjectNotes(props: Props) {
  // Notes and Photos share the shell client. The legacy materials client rewrites /api paths.
  return <QueryClientProvider client={queryClient}>
    <OverlayLayersProvider layers={{ fitVisualViewport: true }}>
      <Notes key={props.projectId} {...props} />
    </OverlayLayersProvider>
  </QueryClientProvider>;
}

function Notes({ projectId, projectName, jobId, onClose }: Props) {
  const { user } = useAuth();
  const edit = user?.access.projects === 'edit' || user?.access.projects === 'manage';
  const access = usePhotoAccess();
  const [body, setBody] = useState('');
  const [photos, setPhotos] = useState<PhotoView[]>([]);
  const [pending, setPending] = useState<string[]>([]);
  const [voice, setVoice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [discard, setDiscard] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [preview, setPreview] = useState<PhotoView>();
  const [version, setVersion] = useState(0);
  const sending = useRef(false);
  const last = useRef<{ payload: string; requestId: string } | undefined>(undefined);
  const hasContent = !!(body.trim() || photos.length || voice);
  const dirty = hasContent || !!pending.length || busy;
  const overLimit = body.length > PROJECT_NOTE_MAX_BODY;
  const wrongJob = photos.some(photo => photo.jobId !== jobId);
  const canSend = !wrongJob && edit && hasContent && !overLimit && !saving && !busy && pending.length === 0;
  const key = [endpoint, projectId, user?.id];
  const feed = useInfiniteQuery({
    queryKey: key, enabled: !!user, staleTime: 0, refetchInterval: 30_000, initialPageParam: 0,
    queryFn: ({ pageParam }) => get<ProjectNotePage>(endpoint + '?' + new URLSearchParams({
      projectId, limit: '25', offset: String(pageParam),
    })),
    getNextPageParam: (page, pages) => {
      const n = pages.reduce((sum, current) => sum + current.data.length, 0);
      return page.data.length && n < page.total ? n : undefined;
    },
  });
  const entries = feed.data?.pages.flatMap(page => page.data) ?? [];
  const notes = Array.from(new Map(entries.map(note => [note.id, note])).values()).reverse();
  const latest = notes.at(-1)?.id;
  const timeline = useRef<HTMLDivElement>(null);
  const postButton = useRef<HTMLButtonElement>(null);
  const follow = useRef(true);
  useLayoutEffect(() => {
    const target = timeline.current;
    if (target && follow.current) target.scrollTop = target.scrollHeight;
  }, [latest, version]);

  useLayoutEffect(() => {
    if (!error || saving) return;
    // The disabled button can lose focus, and the error can push it below a short dialog.
    if (document.activeElement === document.body) postButton.current?.focus({ preventScroll: true });
    postButton.current?.scrollIntoView({ block: 'nearest' });
  }, [error, saving]);

  useEffect(() => {
    if (!dirty) return;
    const guard = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ''; };
    const url = window.location.href;
    const state = window.history.state;
    const back = (event: Event) => {
      if (event.type === 'protech:before-app-back') event.preventDefault();
      else {
        if (url === window.location.href) return;
        if (event.type === 'currententrychange' && (event as Event & { navigationType: string }).navigationType !== 'traverse') return;
        // Restore the project before Wouter unmounts the open recorder on a phone Back gesture.
        event.stopImmediatePropagation();
        window.history.pushState(state, '', url);
      }
      if (!sending.current) setDiscard(true);
    };
    const navigation = (window as Window & { navigation?: EventTarget }).navigation;
    navigation?.addEventListener('currententrychange', back);
    window.addEventListener('protech:before-app-back', back);
    window.addEventListener('popstate', back, true);
    window.addEventListener('beforeunload', guard);
    return () => {
      navigation?.removeEventListener('currententrychange', back);
      window.removeEventListener('protech:before-app-back', back);
      window.removeEventListener('popstate', back, true);
      window.removeEventListener('beforeunload', guard);
    };
  }, [dirty]);

  const onVoice = useCallback((id: string | null, transcript?: string) => {
    setVoice(id);
    if (transcript) setBody(value => [value.trimEnd(), transcript.trim()].filter(Boolean).join('\n'));
  }, []);

  async function submit() {
    if (!canSend || sending.current) return;
    sending.current = true;
    setSaving(true);
    setError('');
    const fields = { projectId, body: body.trim(), photoIds: photos.map(p => p.id), voiceId: voice ?? undefined };
    const payload = JSON.stringify(fields);
    if (last.current?.payload !== payload) last.current = { payload, requestId: crypto.randomUUID() };
    try {
      const note = await post<ProjectNote>(endpoint, { ...fields, requestId: last.current.requestId });
      last.current = undefined;
      follow.current = true;
      setPhotos([]); setBody(''); setVoice(null); setVersion(n => n + 1);
      await queryClient.cancelQueries({ queryKey: key });
      // Show the acknowledged post right away, even if the following refresh loses connectivity.
      queryClient.setQueryData<typeof feed.data>(key, data => ({
        pageParams: data?.pageParams ?? [0],
        pages: (data?.pages ?? [{ data: [], total: 0 }]).map((page, i) => i ? page : {
          total: page.total + 1, data: [note, ...page.data.filter(n => n.id !== note.id)],
        }),
      }));
      void queryClient.invalidateQueries({ queryKey: key });
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Couldn’t confirm the post. Retry to check it without posting twice.');
    } finally {
      sending.current = false;
      setSaving(false);
    }
  }

  return <Dialog open onOpenChange={open => {
    if (open || sending.current) return;
    if (preview) return setPreview(undefined);
    if (dirty) setDiscard(true);
    else onClose();
  }}>
    <DialogContent closeFirst viewport="dynamic" inset="compact" data-testid="project-notes"
      className="flex flex-col gap-3 max-w-xl">
      <DialogHeader>
        <DialogTitle>Project notes</DialogTitle>
        <DialogDescription className="line-clamp-2 break-words">{projectName}</DialogDescription>
      </DialogHeader>
      <div ref={timeline} className="min-h-0 overflow-y-auto overscroll-contain"
        onScroll={e => {
          const area = e.currentTarget;
          follow.current = area.scrollHeight - area.scrollTop - area.clientHeight < 32;
        }} role="log" aria-label="Team updates" data-testid="notes-feed">
        {feed.isPending && <p role="status" className="text-small text-ink-muted">Loading notes…</p>}
        {feed.isError && <LayoutRow role="alert" className="text-small">Couldn’t refresh notes.
          <Button size="sm" variant="outline" onClick={() => void feed.refetch()}>Retry</Button>
        </LayoutRow>}
        {feed.isSuccess && !notes.length && <EmptyState density="compact" icon={MessageSquareText} title="No notes yet"
          description={edit ? 'Share an update with the crew.' : 'Team updates will appear here.'} />}
        {feed.hasNextPage && <Button variant="ghost" tone="brand" size="sm" disabled={feed.isFetching}
          onClick={() => void feed.fetchNextPage()}>Earlier notes</Button>}
        <div className="divide-y divide-line">
          {notes.map(note => <article key={note.id} className="py-3" data-testid="project-note">
            <LayoutStack space="related">
              <LayoutRow space="tight" className="justify-between">
                <strong className="text-control font-semibold [overflow-wrap:anywhere]">{note.author}</strong>
                <time className="text-label text-ink-muted" dateTime={note.createdAt}>{when(note.createdAt)}</time>
              </LayoutRow>
              {note.body && <p className="whitespace-pre-wrap text-body [overflow-wrap:anywhere]">{note.body}</p>}
              {note.voiceId && <audio controls preload={note.id === latest ? "metadata" : "none"} aria-label={'Voice note by ' + note.author}
                className="w-full" src={voiceUrl(note.voiceId)} />}
              {!!note.photos.length && <LayoutRow>
                {note.photos.map((photo, i) => <PhotoTile key={photo.id} photo={photo} label={'View photo ' + (i + 1)}
                  onClick={() => setPreview(photo)} />)}
              </LayoutRow>}
              {!note.voiceId && !note.body && !note.photos.length && <p className="text-small text-ink-muted">Photo unavailable</p>}
            </LayoutStack>
          </article>)}
        </div>
      </div>
      {edit && <LayoutStack space="related" className="shrink-0 border-t border-line pt-3">
        <Textarea aria-label="Project update" data-testid="notes-body" placeholder="Add a note for the crew…"
          rows={2} maxLength={PROJECT_NOTE_MAX_BODY} disabled={saving} value={body}
          onChange={e => { setError(''); setBody(e.target.value); }} />
        {(!!photos.length || error) && <LayoutRow>
          {!!photos.length && <LayoutRow wrap={false} className="max-w-full overflow-x-auto">
            {photos.map((photo, i) => <PhotoTile key={photo.id} photo={photo} remove disabled={saving}
              label={'Remove photo ' + (i + 1)} onClick={() => setPhotos(items => items.filter(p => p.id !== photo.id))} />)}
          </LayoutRow>}
          {error && !overLimit && <p role="alert" className="min-w-0 grow basis-1/2 break-words text-small text-danger">{error}</p>}
        </LayoutRow>}
        {!!pending.length && <PendingPhotos ids={pending}
          detach={id => setPending(ids => ids.filter(x => x !== id))}
          complete={(id, photo) => {
            setPending(ids => ids.filter(x => x !== id));
            setPhotos(items => items.some(p => p.id === photo.id) ? items : [...items, photo]);
          }} />}
        {wrongJob && <p role="alert" className="text-small text-danger">Check the job link or remove photos from the previous job.</p>}
        {overLimit && <p role="alert" className="text-small text-danger">Shorten the transcript to 16,000 characters before posting.</p>}
        <LayoutRow>
          {!busy && access.see && <AddPhotos projectId={projectId} jobId={jobId} projectName={projectName} take={access.take} locked={saving || busy}
            photos={photos} change={setPhotos} pending={pending} setPending={setPending} />}
          <NoteVoice key={version} projectId={projectId} voiceId={voice} onVoice={onVoice} onBusy={setBusy} disabled={saving} />
          {!busy && <Button ref={postButton} className="ml-auto scroll-mb-4" disabled={!canSend} data-testid="notes-post" onClick={() => void submit()}>
            <Send />{saving ? 'Posting…' : 'Post'}
          </Button>}
        </LayoutRow>
      </LayoutStack>}
      {preview && <Dialog open onOpenChange={open => { if (!open) setPreview(undefined); }}>
        <DialogContent closeFirst inset="compact" className="flex max-w-3xl flex-col">
          <DialogHeader>
            <DialogTitle>Project photo</DialogTitle>
            <DialogDescription>{when(preview.takenAt)}</DialogDescription>
          </DialogHeader>
          <img src={preview.urls.annotated ?? preview.urls.display} alt={preview.caption || 'Attached project photo'}
            className="min-h-0 w-full object-contain" />
        </DialogContent>
      </Dialog>}
      <AlertDialog open={discard} onOpenChange={setDiscard}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Discard this note?</AlertDialogTitle>
            <AlertDialogDescription>Unposted text and audio will be lost. Pictures saved to Photos will stay there.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep editing</AlertDialogCancel>
            <AlertDialogAction onClick={() => {
              if (voice) void del(voiceUrl(voice)).catch(() => undefined);
              onClose();
            }}>Discard note</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </DialogContent>
  </Dialog>;
}
