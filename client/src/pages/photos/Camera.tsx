import { useEffect, useMemo, useRef, useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { Camera, Captions, Type } from 'lucide-react';
import type { Markup } from '@shared/photos';
import { cn } from '@/lib/utils';
import { CameraCapture, type CameraShot } from './CameraCapture';
import { Dictation } from './Dictation';
import { drawShapes, fitLabel } from './markupShapes';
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

// Keep explicit line breaks. Replace spaces with soft line breaks for long dictated phrases.
function wrap(text: string, columns: number) {
  return text.trim().split('\n').map(line => {
    const words = line.split(' ');
    let length = 0;
    return words.map((word, index) => {
      const next = length + 1 + word.length;
      const separator = !index ? '' : next > columns ? '\n' : ' ';
      length = separator === ' ' ? next : word.length;
      return separator + word;
    }).join('');
  }).join('\n');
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
  const [text, setText] = useState('');
  const [position, setPosition] = useState({ x: 0.05, y: 0.8 });
  const [overlay, setOverlay] = useState(false);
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

  const markup = useMemo<Markup | undefined>(() => {
    if (!photo || !text.trim()) return;
    const { width, height } = photo;
    const ctx = document.createElement('canvas').getContext('2d')!;
    const shape = fitLabel(ctx, {
      t: 'text', c: '#ffffff', w: 0.008, ...position, text: wrap(text, Math.round(38 * width / Math.max(width, height))),
    }, width, height);
    return { v: 2, shapes: [shape] };
  }, [photo, position, text]);
  useEffect(() => {
    if (!photo || !canvas.current) return;
    const ctx = canvas.current.getContext('2d')!;
    ctx.drawImage(photo, 0, 0);
    if (markup) drawShapes(ctx, markup.shapes, photo.width, photo.height);
  }, [photo, markup]);

  const save = (again: boolean) => onSave({ caption: caption.trim(), markup, poster: shot.poster, durationMs: shot.durationMs }, again);
  const disabled = listening || (!movie && !photo);
  const maxLength = overlay ? 200 : 2000;
  const value = overlay ? text : caption;
  const change = overlay ? setText : setCaption;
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
        {photo && <canvas ref={canvas} width={photo.width} height={photo.height} aria-label="Photo preview" data-testid="camera-preview"
          className={cn('max-h-full max-w-full', overlay && 'cursor-crosshair')}
          onClick={e => {
            if (!overlay) return;
            const box = e.currentTarget.getBoundingClientRect();
            setPosition({ x: (e.clientX - box.left) / box.width, y: (e.clientY - box.top) / box.height });
          }} />}
        {error && <p className="relative bg-black/80 p-3" role="alert">Preview unavailable. Try taking another {movie ? 'video' : 'photo'}.</p>}
      </div>
      <div className="mx-auto w-full max-w-lg space-y-3 px-4 py-3">
        {movie ? <p className="font-semibold">Description</p> :
          <div className="grid grid-cols-2 rounded-full bg-white/10 p-1">
            {[false, true].map(mode => {
              const Icon = mode ? Type : Captions;
              return <button key={String(mode)} type="button" disabled={listening} aria-pressed={overlay === mode}
                onClick={() => { setOverlay(mode); setStatus(''); }} data-testid={mode ? 'camera-overlay' : 'camera-description'}
                className={cn('flex h-10 items-center justify-center gap-2 rounded-full text-sm font-medium', overlay === mode ? 'bg-white text-black' : 'text-white/80')}>
                <Icon className="size-4" />{mode ? 'Text on photo' : 'Description'}
              </button>;
            })}
          </div>}
        <div className="flex items-center gap-2 rounded-2xl bg-white/10 p-2 pl-4">
          <textarea key={String(overlay)} value={value} onChange={e => change(e.target.value)} rows={2}
            className="min-w-0 flex-1 resize-none bg-transparent py-1 text-base text-white outline-none placeholder:text-white/60"
            maxLength={maxLength} aria-label={overlay ? 'Text on photo' : 'Description'} data-testid="camera-input"
            placeholder={overlay ? 'Type or dictate text for the photo' : 'Type or dictate a description'} />
          <Dictation key={overlay ? 'text' : 'caption'} value={value} onChange={change} maxLength={maxLength}
            onListeningChange={active => { if (active) clip.current?.pause(); setListening(active); }} onStatus={setStatus} />
        </div>
        <div role="status" className={cn('flex items-center gap-2 px-1', listening ? 'text-sm text-white' : 'text-xs text-white/70')}>
          {listening && <span aria-hidden className="size-2 shrink-0 rounded-full bg-red-500 motion-safe:animate-pulse" />}
          <span>{status || (overlay ? 'Tap the photo to position text. Edit later in Markup.' : 'Saved below the ' + (movie ? 'video.' : 'photo.'))}</span>
          <span className="ml-auto text-xs tabular-nums text-white/70">{value.length}/{maxLength}</span>
        </div>
        <button type="button" onClick={() => save(true)} disabled={disabled} data-testid="camera-another"
          className="flex h-12 w-full items-center justify-center gap-2 rounded-full bg-white text-[15px] font-semibold text-black disabled:opacity-40">
          <Camera className="size-5" />Save &amp; take another
        </button>
      </div>
    </div>
  );
}
