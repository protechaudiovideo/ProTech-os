import { useLayoutEffect, useRef, useState } from 'react';
import { QueryClientProvider } from '@tanstack/react-query';
import { Camera, Check, ImagePlus, Images, Plus, X } from 'lucide-react';
import type { PhotoView } from '@shared/photos';
import { PROJECT_NOTE_MAX_PHOTOS } from '@shared/projects/project-notes';
import { JobLink } from '@/components/job-link';
import { queryClient as materialsClient } from '../lib/queryClient';
import { EmptyState } from '@/components/ds/empty-state';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { LayoutRow, LayoutStack } from '@/components/ui/layout-stack';
import { usePhotoList, when } from '@/pages/photos/data';
import { onUploaded, queuePhotos, retry, useUploadQueue } from '@/pages/photos/queue';

export function PhotoTile({ photo, label, selected, remove, disabled, onClick }: {
  photo: PhotoView; label: string; selected?: boolean; remove?: boolean; disabled?: boolean; onClick: () => void;
}) {
  return (
    <div className={selected !== undefined ? 'grid aspect-square w-full' : 'grid size-16 shrink-0'}>
      <Button type="button" surface="thumbnail" onClick={onClick} aria-pressed={selected} disabled={disabled}
        aria-label={label} title={photo.caption || when(photo.takenAt)}>
        <img className="size-full object-cover" loading="lazy" alt="" src={photo.urls.annotated ?? photo.urls.thumb} />
        {(selected || remove) && <span className="absolute right-1 top-1 rounded-full bg-surface p-1 text-brand">
          {remove ? <X className="size-4" /> : <Check className="size-4" />}
        </span>}
      </Button>
    </div>
  );
}

function ProjectPhotos({ jobId, selected, capacity, done }: {
  jobId: string; selected: PhotoView[]; capacity: number; done: (photos: PhotoView[]) => void;
}) {
  const query = usePhotoList({ jobId, order: 'newest' });
  const photos = query.data?.pages.flatMap(page => page.photos).filter(p => !p.videoType && p.jobId === jobId) ?? [];
  const [chosen, choose] = useState(selected);
  return <>
    <DialogHeader>
      <DialogTitle>Project photos</DialogTitle>
      <DialogDescription>{chosen.length} of {capacity} selected</DialogDescription>
    </DialogHeader>
    <LayoutStack space="related" className="min-h-0 overflow-y-auto overscroll-contain">
      {query.isPending && <p role="status">Loading photos…</p>}
      {query.isError && <p role="alert">Couldn’t load photos. <Button variant="link" onClick={() => void query.refetch()}>Retry</Button></p>}
      {query.isSuccess && !photos.length && !query.hasNextPage && <EmptyState density="compact" title="No project photos yet" icon={Images} />}
      <div className="grid grid-cols-3 gap-2 sm:grid-cols-4">
        {photos.map((photo, index) => {
          const selected = chosen.some(item => item.id === photo.id);
          return <PhotoTile key={photo.id} photo={photo} selected={selected} disabled={!selected && chosen.length >= capacity}
            label={'Photo ' + (index + 1) + ' · ' + (photo.caption || when(photo.takenAt))}
            onClick={() => choose(selected ? chosen.filter(item => item.id !== photo.id) : [...chosen, photo])} />;
        })}
      </div>
      {query.hasNextPage && <Button variant="outline" onClick={() => void query.fetchNextPage()}
        disabled={query.isFetchingNextPage}>More photos</Button>}
    </LayoutStack>
    <DialogFooter layout="compact">
      <Button onClick={() => done(chosen)} data-testid="notes-attach">Done</Button>
    </DialogFooter>
  </>;
}

type PhotoProps = {
  projectId: string; jobId: string | null; projectName: string; take: boolean; locked: boolean;
  photos: PhotoView[]; change: (value: PhotoView[]) => void;
  pending: string[]; setPending: (ids: string[]) => void;
};
export function AddPhotos({ projectId, jobId, projectName, take, photos, change, pending, setPending, locked }: PhotoProps) {
  const [step, setStep] = useState<'choose' | 'library' | null>(null);
  const camera = useRef<HTMLInputElement>(null);
  const files = useRef<HTMLInputElement>(null);
  const [error, setError] = useState('');
  const capacity = PROJECT_NOTE_MAX_PHOTOS - pending.length;
  function add(input: HTMLInputElement) {
    const chosen = Array.from(input.files ?? []);
    input.value = '';
    if (!chosen.length || !jobId || !take || locked) return;
    if (chosen.length + photos.length > capacity) {
      setError('Choose up to ' + (capacity - photos.length) + ' more photos.');
      return;
    }
    setPending([...pending, ...queuePhotos(chosen, { jobId, customerId: null, label: projectName })]);
    setStep(null);
  }
  return <>
    <Button type="button" size="icon" variant="outline" aria-label="Add photos" title="Add photos" aria-haspopup="dialog"
      data-testid="notes-plus" disabled={locked || !!pending.length || photos.length >= capacity} onClick={() => { setError(''); setStep('choose'); }}>
      <Plus />
    </Button>
    {step && <Dialog open onOpenChange={open => { if (!open) setStep(null); }}>
      <DialogContent viewport="dynamic" inset="compact" closeFirst data-testid="notes-photo-options"
        className="flex flex-col max-w-md gap-3">
        {jobId && step === 'library'
          ? <ProjectPhotos jobId={jobId} selected={photos} capacity={capacity} done={value => { change(value); setStep(null); }} />
          : <>
            <DialogHeader>
              <DialogTitle>Add photos</DialogTitle>
              <DialogDescription>{!jobId ? 'Link this project to a CRM job to add photos.'
                : take ? 'New pictures also save to Project Photos.' : 'Choose from this project’s photos.'}</DialogDescription>
            </DialogHeader>
            {!jobId && <QueryClientProvider client={materialsClient}>
              <JobLink module="projects" recordId={projectId} projectDetails />
            </QueryClientProvider>}
            {jobId && <LayoutStack space="tight">
              <Button surface="dialog-row" onClick={() => setStep('library')} data-testid="notes-browse">
                <Images className="text-brand" />Project photos
              </Button>
              {take && <>
                <Input hidden type="file" accept="image/*" capture="environment" ref={camera}
                  data-testid="notes-capture" onChange={event => add(event.currentTarget)} />
                <Input hidden type="file" accept="image/*" multiple ref={files} onChange={event => add(event.currentTarget)} />
                <Button surface="dialog-row" onClick={() => camera.current?.click()}>
                  <Camera className="text-brand" />Take a photo
                </Button>
                <Button surface="dialog-row" onClick={() => files.current?.click()}>
                  <ImagePlus className="text-brand" />Upload from device
                </Button>
              </>}
              {error && <p role="alert" className="text-small text-danger">{error}</p>}
            </LayoutStack>}
          </>}
      </DialogContent>
    </Dialog>}
  </>;
}

export function PendingPhotos({ ids, complete, detach }: {
  ids: string[]; complete: (id: string, photo: PhotoView) => void; detach: (id: string) => void;
}) {
  const queue = useUploadQueue();
  // Only attach the exact captures this composer queued. Uploads from the same job can finish out of order.
  useLayoutEffect(() => onUploaded((photo, id) => {
    if (ids.includes(id)) complete(id, photo);
  }), [ids, complete]);
  return ids.map((id, index) => {
    const item = queue.find(q => q.id === id);
    const failed = item?.status === 'failed' || !!item?.error;
    return <LayoutRow key={id} space="tight" className="text-small">
      <span className="min-w-0 flex-1">{'Photo ' + (index + 1) + ' · '}
        {failed ? item?.error || 'Upload failed' : item?.status === 'waiting' ? 'Waiting for connection…' : 'Saving to Photos…'}</span>
      {failed && <Button size="sm" variant="outline" onClick={() => retry(id)}>Retry</Button>}
      <Button size="sm" variant="ghost" aria-label={'Detach upload ' + (index + 1)} onClick={() => detach(id)}><X /></Button>
    </LayoutRow>;
  });
}
