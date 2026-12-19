import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { Camera, Captions, PencilLine } from 'lucide-react';
import type { Markup } from '@shared/photos';
import { cn } from '@/lib/utils';
import { CameraCapture, type CameraShot } from './CameraCapture';
import { Dictation } from './Dictation';
import { MarkupEditor } from './markup';
import { renderMarkup } from './markupRender';
import type { CaptureDetails } from './prepare';

interface Props {
  label: string;
  onClose: (added: boolean) => void;
  onFallback: () => void;
  onSave: (file: File, capture: CaptureDetails) => void;
}

export function InAppCamera({ label, onFallback, onClose, onSave }: Props) {
  const [shot, setShot] = useState<CameraShot>();
  const [added, setAdded] = useState(false);
  return (
    <Dialog.Root open>
      <Dialog.Portal>
        <Dialog.Content data-covers-bar="" data-full-height="" data-testid="in-app-camera" aria-describedby={undefined}
          className="fixed inset-0 z-[150] flex flex-col bg-black text-white outline-none"
          style={{ maxHeight: 'none', overflow: 'hidden', overscrollBehavior: 'none' }}
          onOpenAutoFocus={e => e.preventDefault()} onEscapeKeyDown={e => e.preventDefault()} onInteractOutside={e => e.preventDefault()}>
          <Dialog.Title className="sr-only">Camera for {label}</Dialog.Title>
          <CameraCapture paused={!!shot} label={label} onClose={() => onClose(added)} onFallback={onFallback} onCapture={setShot} />
          {shot && (
            <Review shot={shot} label={label} onRetake={() => setShot(undefined)} onSave={(details, again) => {
              onSave(shot.file, details);
              if (again) { setAdded(true); setShot(undefined); }
              else onClose(true);
            }} />
          )}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function Review({ shot, label, onRetake, onSave }: {
  shot: CameraShot; label: string; onRetake: () => void; onSave: (details: CaptureDetails, again: boolean) => void;
}) {
  const [url, setUrl] = useState('');
  const [photo, setPhoto] = useState<HTMLImageElement>();
  const [error, setError] = useState(false);
  const canvas = useRef<HTMLCanvasElement>(null);
  const clip = useRef<HTMLVideoElement>(null);
  const [caption, setCaption] = useState('');
  const description = useRef<HTMLTextAreaElement>(null);
  const [markup, setMarkup] = useState<Markup>();
  const [editing, setEditing] = useState(false);
  const [listening, setListening] = useState(false);
  const [status, setStatus] = useState('');
  const movie = !!shot.poster;
  useEffect(() => {
    const src = URL.createObjectURL(shot.file);
    const img = new Image();
    if (movie) setUrl(src);
    else {
      img.onload = () => setPhoto(img);
      img.onerror = () => setError(true);
      img.src = src;
    }
    return () => { img.onload = img.onerror = null; URL.revokeObjectURL(src); };
  }, [shot, movie]);

  useLayoutEffect(() => {
    if (photo && canvas.current) renderMarkup(canvas.current, photo, markup);
  }, [photo, markup, editing]);

  if (editing && photo) {
    return <MarkupEditor image={photo} markup={markup} onClose={() => setEditing(false)}
      onApply={next => { setMarkup(next); setEditing(false); }} />;
  }

  const save = (again: boolean) => onSave({ caption: caption.trim(), markup, poster: shot.poster, durationMs: shot.durationMs }, again);
  const disabled = listening || (!movie && !photo);
  return (
    <div data-testid="camera-review" className="absolute inset-x-0 flex flex-col overflow-y-auto bg-black"
      style={{ top: 'var(--vv-top, 0px)', height: 'var(--vv-height, 100dvh)', padding: 'env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left)' }}>
      <header className="grid grid-cols-[auto_1fr_auto] items-center gap-4 px-4 py-2 text-[15px] font-semibold">
        <button type="button" className="h-11 px-1" onClick={onRetake} data-testid="camera-retake">Retake</button>
        <span className="truncate text-center">{label}</span>
        <button type="button" disabled={disabled} onClick={() => save(false)} data-testid="camera-save"
          className="h-10 rounded-full bg-brand px-5 text-white disabled:opacity-40">Save</button>
      </header>
      <div className="relative flex min-h-20 flex-1 items-center justify-center">
        {movie && url && <video ref={clip} controls playsInline src={url} onError={() => setError(true)}
          className="absolute inset-0 size-full object-contain" data-testid="camera-clip" />}
        {photo && <canvas ref={canvas} aria-label="Photo preview" data-testid="camera-preview" className="max-h-full max-w-full" />}
        {error && <p className="relative bg-black/80 p-3" role="alert">Preview unavailable. Try taking another {movie ? 'video' : 'photo'}.</p>}
      </div>
      <div className="mx-auto w-full max-w-lg space-y-3 px-4 py-3">
        {movie ? <p className="font-semibold">Description</p> :
          <div className="grid grid-cols-2 gap-2 text-sm font-medium">
            <button type="button" onClick={() => description.current?.focus()} data-testid="camera-description"
              className="flex h-11 items-center justify-center gap-2 rounded-full bg-white text-black">
              <Captions className="size-4" />Description
            </button>
            <button type="button" disabled={disabled} onClick={() => { setStatus(''); setEditing(true); }} data-testid="camera-markup"
              className="flex h-11 items-center justify-center gap-2 rounded-full bg-white/15 text-white active:bg-white/25 disabled:opacity-40">
              <PencilLine className="size-4" />{markup ? 'Edit markup' : 'Markup'}
            </button>
          </div>}
        <div className="flex items-center gap-2 rounded-2xl bg-white/10 p-2 pl-4">
          <textarea ref={description} value={caption} onChange={e => setCaption(e.target.value)} rows={2}
            className="min-w-0 flex-1 resize-none bg-transparent py-1 text-base text-white outline-none placeholder:text-white/60"
            maxLength={2000} aria-label="Description" data-testid="camera-input" placeholder="Type or dictate a description" />
          <Dictation value={caption} onChange={setCaption} maxLength={2000}
            onListeningChange={active => { if (active) clip.current?.pause(); setListening(active); }} onStatus={setStatus} />
        </div>
        <div role="status" className={cn('flex items-center gap-2 px-1', listening ? 'text-sm text-white' : 'text-xs text-white/70')}>
          {listening && <span aria-hidden className="size-2 shrink-0 rounded-full bg-red-500 motion-safe:animate-pulse" />}
          <span>{status || (movie ? 'Saved below the video.' : 'Saved below the photo.')}</span>
          <span className="ml-auto text-xs tabular-nums text-white/70">{caption.length}/2000</span>
        </div>
        <button type="button" onClick={() => save(true)} disabled={disabled} data-testid="camera-another"
          className="flex h-12 w-full items-center justify-center gap-2 rounded-full bg-white text-[15px] font-semibold text-black disabled:opacity-40">
          <Camera className="size-5" />Save &amp; take another
        </button>
      </div>
    </div>
  );
}
