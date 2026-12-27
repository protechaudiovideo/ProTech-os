import { LayoutStack } from '@/components/ui/layout-stack';
import { useEffect, useState } from 'react';
import { Download, Share } from 'lucide-react';
import { isVideoType, type PhotoView } from '@shared/photos';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { when } from './data';

// Keep memory bounded even for a 500-photo selection. The second tap gives Safari a
// fresh user gesture after fetching originals, which Web Share requires.
const PHOTO_BATCH = 10;

export function SavePhotos({ photos, onClose }: { photos: PhotoView[]; onClose: () => void }) {
  const [offset, setOffset] = useState(0);
  const [ready, setReady] = useState<File[] | null>(null);
  const [error, setError] = useState('');
  const [sharing, setSharing] = useState(false);
  const [fallback, setFallback] = useState(false);
  const canShare = typeof navigator.share === 'function' && typeof navigator.canShare === 'function';
  const batchSize = photos.some(p => p.videoType) ? 1 : PHOTO_BATCH;
  const current = photos.slice(offset, offset + batchSize);
  const next = offset + current.length;
  const sources = JSON.stringify(current.map(p => p.urls.original));
  useEffect(() => {
    if (!canShare || fallback) return;
    const controller = new AbortController();
    const { signal } = controller;
    const prepare = async () => {
      const files: File[] = [];
      for (const url of JSON.parse(sources) as string[]) {
        const res = await fetch(url, { signal, credentials: 'same-origin' });
        if (!res.ok) throw new Error('Unavailable original');
        const blob = await res.blob();
        if (!blob.size || (!blob.type.startsWith('image/') && !isVideoType(blob.type))) throw new Error('Invalid original');
        const ext = blob.type.split('/')[1].replace('jpeg', 'jpg');
        files.push(new File([blob], `ProTech-${offset + files.length + 1}.${ext}`, { type: blob.type }));
      }
      if (signal.aborted) return;
      if (navigator.canShare({ files })) setReady(files);
      else setFallback(true);
    };
    void prepare().catch(() => {
      if (!signal.aborted) {
        setError('Could not prepare this group. Try the individual photos below.');
        setFallback(true);
      }
    });
    return () => controller.abort();
  }, [canShare, sources, fallback, offset]);

  const share = async () => {
    if (!ready || sharing) return;
    setSharing(true);
    try {
      await navigator.share({ files: ready });
      if (next === photos.length) onClose();
      else { setReady(null); setOffset(next); }
    } catch (e) {
      if ((e as Error).name !== 'AbortError') {
        setFallback(true);
        setError('Sharing is unavailable. Use the individual downloads below.');
      }
    } finally { setSharing(false); }
  };
  const individual = !canShare || fallback;
  return (
    <Dialog open onOpenChange={open => { if (!open) onClose(); }}>
      <DialogContent className="max-w-sm" data-testid="dialog-save-photos">
        <DialogHeader>
          <DialogTitle>Save {photos.length === 1 ? 'photo' : 'photos'}</DialogTitle>
          <DialogDescription>
            {individual ? 'Choose an original to download.' : 'To save originals on iPhone, choose Save Image or Save Video in the share sheet.'}
          </DialogDescription>
        </DialogHeader>
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        {individual ? (
          <div className="max-h-[50dvh] overflow-y-auto divide-y divide-line">
            {photos.slice(offset).map(p => (
              <a key={p.id} download href={p.urls.original + (p.urls.original.includes('?') ? '&' : '?') + 'download=1'}
                className="flex min-h-12 items-center gap-3 py-1 text-sm text-brand">
                <img alt="" loading="lazy" className="size-10 rounded-lg object-cover" src={p.urls.thumb} />
                {when(p.takenAt)}<Download className="ml-auto size-4" />
              </a>
            ))}
          </div>
        ) : (
          <Button disabled={!ready || sharing} onClick={share} data-testid="share-originals">
            <Share />{ready ? (photos.length > batchSize ? `Share ${offset + 1}–${next} of ${photos.length}` : 'Open share sheet') : 'Preparing photos…'}
          </Button>
        )}
        {individual && photos.length > 1 && (
          <LayoutStack space="related">
            {Array.from({ length: Math.ceil(photos.length / 100) }, (_, index) => {
              const start = index * 100;
              const batch = photos.slice(start, start + 100);
              return (
                <Button asChild key={start} variant="outline">
                  <a download href={`/api/photos/zip?ids=${batch.map(p => p.id).join(',')}`}>
                    <Download /> {photos.length <= 100 ? 'Download all' : `Download ${start + 1}–${start + batch.length}`} (ZIP)
                  </a>
                </Button>
              );
            })}
          </LayoutStack>
        )}
      </DialogContent>
    </Dialog>
  );
}
