import { lazy, Suspense, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Check, ImagePlus, Unlink } from 'lucide-react';
import type { Device } from '@shared/layout/types';
import type { PhotoView } from '@shared/photos';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { LayoutRow, LayoutStack } from '@/components/ui/layout-stack';
import { Input } from '@/components/ui/input';
import { get } from '@/lib/api';
import { usePhotoAccess, usePhotoList, when } from '@/pages/photos/data';
import { API } from '../api';
import { ConfirmDialog } from './dialogs';
import { ed, useEditor } from './store';

const Viewer = lazy(() => import('@/pages/photos/viewer').then(m => ({ default: m.PhotoViewer })));
const limit = 12;
type Linked = { jobId: string; issued: boolean; photos: PhotoView[] };

function Picker({ jobId, linked, add }: { jobId: string; linked: string[]; add: (ids: string[]) => void }) {
  const [selected, select] = useState<string[]>([]);
  const [filter, setFilter] = useState('');
  const query = usePhotoList({ jobId, order: 'newest', q: filter.trim() });
  const photos = query.data?.pages.flatMap(page => page.photos).filter(p => p.jobId === jobId && !p.videoType && !p.deletedAt) ?? [];
  return <>
    <DialogHeader>
      <DialogTitle>Link project photos</DialogTitle>
      <DialogDescription>Choose the photos showing this device. {selected.length + linked.length} of {limit} selected.</DialogDescription>
    </DialogHeader>
    <Input aria-label="Search project photos" placeholder="Search captions or tags" maxLength={100}
      value={filter} onChange={event => setFilter(event.target.value)} />
    <LayoutStack space="related" className="min-h-0 overflow-y-auto overscroll-contain">
      {query.isPending && <p role="status">Loading photos…</p>}
      {query.isError && <p role="alert">Couldn’t load project photos. <Button variant="link" onClick={() => void query.refetch()}>Retry</Button></p>}
      {query.isSuccess && !photos.length && !query.hasNextPage &&
        <p className="text-small text-ink-muted">{filter.trim() ? 'No matching photos.' : 'No photos on this project yet.'}</p>}
      <div className="grid grid-cols-3 gap-2 sm:grid-cols-4">
        {photos.map((photo, index) => {
          const existing = linked.includes(photo.id);
          const picked = selected.includes(photo.id);
          const name = photo.caption || when(photo.takenAt);
          return <div key={photo.id} className="grid aspect-square">
            <Button type="button" surface="thumbnail" aria-pressed={existing || picked}
              aria-label={'Photo ' + (index + 1) + ' · ' + name + (existing ? ' · already linked' : '')} title={name}
              disabled={existing || (!picked && linked.length + selected.length >= limit)}
              onClick={() => select(picked ? selected.filter(id => id !== photo.id) : [...selected, photo.id])}>
              <img loading="lazy" alt="" className="size-full object-cover" src={photo.urls.annotated ?? photo.urls.thumb} />
              {(picked || existing) && <span className="absolute right-1 top-1 rounded-full bg-surface p-1 text-brand"><Check /></span>}
            </Button>
          </div>;
        })}
      </div>
      {query.hasNextPage && <Button variant="outline" disabled={query.isFetchingNextPage}
        onClick={() => void query.fetchNextPage()}>More photos</Button>}
    </LayoutStack>
    <DialogFooter layout="compact">
      <Button disabled={!selected.length} onClick={() => add(selected)} data-testid="link-plan-photos">
        {selected.length > 1 ? 'Link ' + selected.length + ' photos' : 'Link photo'}
      </Button>
    </DialogFooter>
  </>;
}

export default function PlanPhotos({ device, readOnly }: { device: Device; readOnly: boolean }) {
  const { see } = usePhotoAccess();
  const planId = useEditor(s => s.planId);
  const linked = device.photoIds ?? [];
  const [picking, setPicking] = useState(false);
  const [removing, remove] = useState<string>();
  const [preview, show] = useState<string>();
  const opener = useRef<HTMLButtonElement | null>(null);
  const url = API + '/plans/' + planId + '/photos?ids=' + linked.join(',');
  const query = useQuery({ queryKey: [url], queryFn: () => get<Linked>(url),
    enabled: see && (!!linked.length || picking), staleTime: 0, gcTime: 0, retry: false });
  if (!see || (readOnly && !linked.length)) return null;
  const data = query.isError ? undefined : query.data;
  const items = linked.flatMap(id => data?.photos.filter(p => p.id === id) ?? []);
  const index = items.findIndex(p => p.id === preview);
  const editable = !readOnly && !data?.issued;
  const update = (ids: string[]) => {
    if (!editable) return;
    ed.change(doc => {
      const target = doc.devices.find(d => d.id === device.id);
      if (!target) return;
      if (ids.length) target.photoIds = ids;
      else delete target.photoIds;
    });
  };
  const retry = <p className="text-small" role="alert">Couldn’t load photos. <Button variant="link" onClick={() => void query.refetch()}>Retry</Button></p>;
  return <LayoutStack space="tight" data-testid="plan-photos">
    {!!linked.length && <p className="text-label font-medium">{data?.issued ? 'Photos at issue' : 'Project photos'}</p>}
    {!!linked.length && query.isPending && <p role="status" className="text-small">Loading photos…</p>}
    {!!linked.length && query.isError && retry}
    {data && linked.map((id, i) => {
      const photo = items.find(p => p.id === id);
      const label = photo?.caption || (photo ? when(photo.takenAt) : 'Photo unavailable');
      return <LayoutRow key={id} space="tight" wrap={false}>
        {photo ? <Button surface="cell" className="flex min-w-0 flex-1 items-center gap-2 text-left"
          aria-label={'View photo ' + (i + 1) + ' · ' + label}
          onClick={event => { opener.current = event.currentTarget; show(id); }}>
          <img src={photo.urls.annotated ?? photo.urls.thumb} className="size-12 shrink-0 rounded-md object-cover" alt="" />
          <span className="line-clamp-2 min-w-0 break-words text-small">{label}</span>
        </Button> : <span className="flex-1 text-small text-ink-muted">{label}</span>}
        {editable && <Button variant="ghost" size="icon" aria-label={'Unlink photo ' + (i + 1)} title="Unlink photo"
          onClick={() => remove(id)}><Unlink /></Button>}
      </LayoutRow>;
    })}
    {editable && linked.length < limit && <Button size="sm" variant="outline" aria-haspopup="dialog" data-testid="plan-link-photo"
      onClick={() => setPicking(true)}><ImagePlus /> Link project photo</Button>}
    {picking && editable && <Dialog open onOpenChange={setPicking}>
      <DialogContent viewport="dynamic" inset="compact" closeFirst className="flex max-w-lg flex-col gap-3" data-testid="plan-photo-picker">
        {data ? <Picker jobId={data.jobId} linked={linked} add={ids => { update([...linked, ...ids]); setPicking(false); }} />
          : <DialogHeader><DialogTitle>Link project photos</DialogTitle>
            <DialogDescription>Choose photos from this project.</DialogDescription>{query.isError ? retry : <p role="status">Loading…</p>}
          </DialogHeader>}
      </DialogContent>
    </Dialog>}
    {removing && <ConfirmDialog open title="Unlink photo?" description="The photo stays in the project and on any other devices."
      confirm="Unlink" onCancel={() => remove(undefined)} onConfirm={() => { update(linked.filter(id => id !== removing)); remove(undefined); }} />}
    {index >= 0 && <Suspense fallback={<p role="status">Opening photo…</p>}>
      <Viewer planMode photos={items} index={index} opener={opener.current} onIndex={i => show(items[i]?.id)}
        onClose={() => { show(undefined); void query.refetch(); }} />
    </Suspense>}
  </LayoutStack>;
}
