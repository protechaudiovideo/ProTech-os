// Markup (PHO-031..036): CompanyCam-style editing. Draw with a pen, arrows, lines, boxes, circles and text labels in
// six colors and three sizes, undo and redo, and crop and rotate the photo, by touch or mouse. Saving keeps the edit
// as data (the shapes, the turn and the crop, so it can be changed again) and a flattened JPEG made here in the
// browser; that becomes the photo's marked-up copy. The original photo is never changed.
//
// Geometry: the original is turned clockwise by `rotate`, then cut to `crop` (fractions of the turned photo): that
// is the frame. Shapes are fractions of the frame, so text stays upright. Changing the crop or the turn later moves
// the shapes with the photo (remapShapes).
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type * as React from 'react';
import { ArrowUpRight, Circle, Crop, Minus, Pencil, Redo2, RotateCcw, Square, Trash2, Type, Undo2 } from 'lucide-react';
import {
  MARKUP_COLORS, MARKUP_WIDTHS, frameHeader, markupChangesPhoto, type Markup, type MarkupCrop, type MarkupRotation, type MarkupShape, type PhotoView,
} from '@shared/photos';
import { useToast } from '@/hooks/use-toast';
import { ApiError, get } from '@/lib/api';
import { cn } from '@/lib/utils';
import { toJpeg } from './prepare';

type Tool = 'pen' | 'arrow' | 'line' | 'rect' | 'circle' | 'text';
const TOOLS: Array<{ key: Tool; label: string; icon: typeof Pencil }> = [
  { key: 'pen', label: 'Pen', icon: Pencil }, { key: 'arrow', label: 'Arrow', icon: ArrowUpRight }, { key: 'line', label: 'Line', icon: Minus },
  { key: 'rect', label: 'Box', icon: Square }, { key: 'circle', label: 'Circle', icon: Circle }, { key: 'text', label: 'Text', icon: Type },
];
const COLOR_NAMES = ['Red', 'Yellow', 'Green', 'Blue', 'White', 'Black'];
const SIZE_NAMES = ['Thin', 'Medium', 'Thick'];
const FULL: MarkupCrop = { x: 0, y: 0, w: 1, h: 1 };

// ---------- Geometry ----------

export interface Frame { rotate: MarkupRotation; crop: MarkupCrop }
type Pt = { x: number; y: number };

/** A point of the original (fractions) on the photo turned clockwise by r. */
export function origToRot(p: Pt, r: MarkupRotation): Pt {
  if (r === 90) return { x: 1 - p.y, y: p.x };
  if (r === 180) return { x: 1 - p.x, y: 1 - p.y };
  if (r === 270) return { x: p.y, y: 1 - p.x };
  return p;
}
export const rotToOrig = (p: Pt, r: MarkupRotation): Pt => origToRot(p, ((360 - r) % 360) as MarkupRotation);
const frameToOrig = (p: Pt, f: Frame) => rotToOrig({ x: f.crop.x + p.x * f.crop.w, y: f.crop.y + p.y * f.crop.h }, f.rotate);
const origToFrame = (p: Pt, f: Frame) => { const q = origToRot(p, f.rotate); return { x: (q.x - f.crop.x) / f.crop.w, y: (q.y - f.crop.y) / f.crop.h }; };

/** The frame's size in pixels for a photo of w × h. */
export function frameSize(w: number, h: number, f: Frame) {
  const [rw, rh] = f.rotate % 180 ? [h, w] : [w, h];
  return { rw, rh, fw: Math.max(1, Math.round(rw * f.crop.w)), fh: Math.max(1, Math.round(rh * f.crop.h)) };
}

/** Moves shapes drawn on one frame onto another (after a new crop or turn), keeping their size on the photo. */
export function remapShapes(shapes: MarkupShape[], from: Frame, to: Frame, w: number, h: number): MarkupShape[] {
  // Shapes that end up far outside the new frame are kept (a later, wider crop shows them again) but held within
  // the range the server accepts.
  const lim = (n: number) => Math.min(2, Math.max(-1, n));
  const m = (x: number, y: number) => { const q = origToFrame(frameToOrig({ x, y }, from), to); return { x: lim(q.x), y: lim(q.y) }; };
  const a = frameSize(w, h, from); const b = frameSize(w, h, to);
  const k = Math.max(a.fw, a.fh) / Math.max(b.fw, b.fh);
  return shapes.map((s) => {
    const sw = Math.min(0.1, s.w * k);
    if (s.t === 'pen') {
      const pts: number[] = [];
      for (let i = 0; i + 1 < s.pts.length; i += 2) { const q = m(s.pts[i]!, s.pts[i + 1]!); pts.push(q.x, q.y); }
      return round({ ...s, w: sw, pts });
    }
    if (s.t === 'text') { const q = m(s.x, s.y); return round({ ...s, w: sw, x: q.x, y: q.y }); }
    const p1 = m(s.x1, s.y1); const p2 = m(s.x2, s.y2);
    return round({ ...s, w: sw, x1: p1.x, y1: p1.y, x2: p2.x, y2: p2.y });
  });
}

/** Draws the original, turned and cropped to the frame, filling a canvas of cw × ch. */
export function drawFrame(ctx: CanvasRenderingContext2D, img: HTMLImageElement, f: Frame, cw: number, ch: number) {
  const W = img.naturalWidth; const H = img.naturalHeight;
  const { rw, rh } = frameSize(W, H, f);
  ctx.save();
  ctx.scale(cw / (rw * f.crop.w), ch / (rh * f.crop.h));
  ctx.translate(-f.crop.x * rw, -f.crop.y * rh);
  if (f.rotate === 90) { ctx.translate(rw, 0); ctx.rotate(Math.PI / 2); }
  else if (f.rotate === 180) { ctx.translate(rw, rh); ctx.rotate(Math.PI); }
  else if (f.rotate === 270) { ctx.translate(0, rh); ctx.rotate(-Math.PI / 2); }
  ctx.drawImage(img, 0, 0);
  ctx.restore();
}

/** Draws shapes on a canvas of the given size (coordinates are fractions of it). */
export function drawShapes(ctx: CanvasRenderingContext2D, shapes: MarkupShape[], w: number, h: number) {
  const long = Math.max(w, h);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  for (const s of shapes) {
    const lw = Math.max(1, s.w * long);
    ctx.strokeStyle = s.c;
    ctx.fillStyle = s.c;
    ctx.lineWidth = lw;
    if (s.t === 'pen') {
      ctx.beginPath();
      ctx.moveTo(s.pts[0]! * w, s.pts[1]! * h);
      if (s.pts.length === 2) ctx.lineTo(s.pts[0]! * w + 0.01, s.pts[1]! * h);
      for (let i = 2; i + 1 < s.pts.length; i += 2) ctx.lineTo(s.pts[i]! * w, s.pts[i + 1]! * h);
      ctx.stroke();
    } else if (s.t === 'text') {
      const size = Math.max(10, s.w * 5 * long);
      ctx.font = `600 ${size}px -apple-system, BlinkMacSystemFont, 'Segoe UI', system-ui, sans-serif`;
      ctx.textBaseline = 'top';
      ctx.lineWidth = Math.max(2, size / 7);
      ctx.strokeStyle = s.c === '#111111' ? '#ffffff' : '#000000';
      ctx.strokeText(s.text, s.x * w, s.y * h);
      ctx.fillText(s.text, s.x * w, s.y * h);
    } else {
      const x1 = s.x1 * w; const y1 = s.y1 * h; const x2 = s.x2 * w; const y2 = s.y2 * h;
      ctx.beginPath();
      if (s.t === 'rect') ctx.strokeRect(Math.min(x1, x2), Math.min(y1, y2), Math.abs(x2 - x1), Math.abs(y2 - y1));
      else if (s.t === 'circle') {
        ctx.ellipse((x1 + x2) / 2, (y1 + y2) / 2, Math.abs(x2 - x1) / 2, Math.abs(y2 - y1) / 2, 0, 0, Math.PI * 2);
        ctx.stroke();
      } else {
        ctx.moveTo(x1, y1);
        ctx.lineTo(x2, y2);
        ctx.stroke();
        if (s.t === 'arrow') {
          const head = Math.max(lw * 3.5, long * 0.025);
          const a = Math.atan2(y2 - y1, x2 - x1);
          ctx.beginPath();
          ctx.moveTo(x2, y2);
          ctx.lineTo(x2 - head * Math.cos(a - Math.PI / 7), y2 - head * Math.sin(a - Math.PI / 7));
          ctx.lineTo(x2 - head * Math.cos(a + Math.PI / 7), y2 - head * Math.sin(a + Math.PI / 7));
          ctx.closePath();
          ctx.fill();
        }
      }
    }
  }
}

function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('The photo could not be loaded.'));
    img.src = url;
  });
}

/** Fits a w × h box into the element (ResizeObserver). */
function useFit(el: React.RefObject<HTMLDivElement | null>, w: number, h: number) {
  const [box, setBox] = useState({ w: 0, h: 0 });
  useLayoutEffect(() => {
    const node = el.current;
    if (!node || !w || !h) return;
    const fit = () => {
      const r = node.getBoundingClientRect();
      const s = Math.min(r.width / w, r.height / h);
      setBox({ w: Math.max(1, Math.floor(w * s)), h: Math.max(1, Math.floor(h * s)) });
    };
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(node);
    return () => ro.disconnect();
  }, [el, w, h]);
  return box;
}

// ---------- The editor ----------

export function MarkupEditor({ photo, onClose, onSaved }: { photo: PhotoView; onClose: () => void; onSaved: (p: PhotoView) => void }) {
  const { toast } = useToast();
  const [img, setImg] = useState<HTMLImageElement | null>(null);
  const [shapes, setShapes] = useState<MarkupShape[]>([]);
  const [redo, setRedo] = useState<MarkupShape[]>([]);
  const [frame, setFrame] = useState<Frame>({ rotate: 0, crop: FULL });
  const [cropping, setCropping] = useState<Frame | null>(null);
  const [tool, setTool] = useState<Tool>('pen');
  const [color, setColor] = useState<string>(MARKUP_COLORS[0]);
  const [size, setSize] = useState(1);
  const [textAt, setTextAt] = useState<Pt | null>(null);
  const [text, setText] = useState('');
  const [saving, setSaving] = useState(false);
  const area = useRef<HTMLDivElement>(null);
  const base = useRef<HTMLCanvasElement>(null);
  const cv = useRef<HTMLCanvasElement>(null);
  const draft = useRef<MarkupShape | null>(null);

  // The original (≤ 2560 px) is drawn under the shapes and used for the saved copy; the saved edit is loaded too.
  useEffect(() => {
    let live = true;
    Promise.all([loadImage(photo.urls.original), get<{ markup: Markup | null }>(`/api/photos/${photo.id}`)])
      .then(([i, d]) => {
        if (!live) return;
        setImg(i);
        setShapes(d.markup?.shapes ?? []);
        setFrame({ rotate: (d.markup?.rotate ?? 0) as MarkupRotation, crop: d.markup?.crop ?? FULL });
      })
      .catch((err) => { toast({ title: 'Cannot mark up this photo', description: err instanceof Error ? err.message : '', variant: 'destructive' }); onClose(); });
    return () => { live = false; };
  }, [photo.id]); // eslint-disable-line react-hooks/exhaustive-deps

  // Drawing shows the frame; cropping shows the whole turned photo with the crop box over it.
  const shown: Frame = cropping ? { rotate: cropping.rotate, crop: FULL } : frame;
  const dims = img ? frameSize(img.naturalWidth, img.naturalHeight, shown) : { fw: 0, fh: 0, rw: 0, rh: 0 };
  const box = useFit(area, dims.fw, dims.fh);

  useEffect(() => {
    const c = base.current;
    if (!c || !img || !box.w) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    c.width = Math.round(box.w * dpr); c.height = Math.round(box.h * dpr);
    const ctx = c.getContext('2d')!;
    ctx.clearRect(0, 0, c.width, c.height);
    drawFrame(ctx, img, shown, c.width, c.height);
  }, [img, box.w, box.h, shown.rotate, shown.crop.x, shown.crop.y, shown.crop.w, shown.crop.h]); // eslint-disable-line react-hooks/exhaustive-deps

  const redraw = () => {
    const c = cv.current;
    if (!c || !box.w) return;
    const dpr = window.devicePixelRatio || 1;
    if (c.width !== Math.round(box.w * dpr) || c.height !== Math.round(box.h * dpr)) { c.width = Math.round(box.w * dpr); c.height = Math.round(box.h * dpr); }
    const ctx = c.getContext('2d')!;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, c.width, c.height);
    if (!cropping) drawShapes(ctx, draft.current ? [...shapes, draft.current] : shapes, c.width, c.height);
  };
  useEffect(redraw); // after every render

  const at = (e: React.PointerEvent) => {
    const r = cv.current!.getBoundingClientRect();
    return { x: Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)), y: Math.min(1, Math.max(0, (e.clientY - r.top) / r.height)) };
  };
  const width = MARKUP_WIDTHS[size]!;
  const down = (e: React.PointerEvent) => {
    if (textAt || cropping) return;
    const p = at(e);
    if (tool === 'text') { setTextAt(p); setText(''); return; }
    (e.target as HTMLElement).setPointerCapture?.(e.pointerId);
    draft.current = tool === 'pen' ? { t: 'pen', c: color, w: width, pts: [p.x, p.y] } : { t: tool, c: color, w: width, x1: p.x, y1: p.y, x2: p.x, y2: p.y };
    redraw();
  };
  const move = (e: React.PointerEvent) => {
    const d = draft.current;
    if (!d) return;
    const p = at(e);
    if (d.t === 'pen') { if (d.pts.length < 19_998) d.pts.push(p.x, p.y); } else if (d.t !== 'text') { d.x2 = p.x; d.y2 = p.y; }
    redraw();
  };
  const up = () => {
    const d = draft.current;
    draft.current = null;
    if (!d) return;
    const tiny = d.t !== 'pen' && d.t !== 'text' && Math.hypot(d.x2 - d.x1, d.y2 - d.y1) < 0.01;
    if (!tiny) { setShapes((s) => [...s, round(d)]); setRedo([]); } else redraw();
  };
  const addText = () => {
    if (textAt && text.trim()) { setShapes((s) => [...s, { t: 'text', c: color, w: width, x: textAt.x, y: textAt.y, text: text.trim().slice(0, 200) }]); setRedo([]); }
    setTextAt(null);
  };

  // Crop and rotate: the turn and the box are drafts until Done, which moves the shapes with the photo.
  const startCrop = () => { setTextAt(null); setCropping({ ...frame }); };
  const doneCrop = () => {
    if (!cropping || !img) return;
    const next = { rotate: cropping.rotate, crop: roundCrop(cropping.crop) };
    setShapes((s) => remapShapes(s, frame, next, img.naturalWidth, img.naturalHeight));
    setRedo((r) => remapShapes(r, frame, next, img.naturalWidth, img.naturalHeight));
    setFrame(next);
    setCropping(null);
  };
  const rotateLeft = () => setCropping((c) => {
    if (!c) return c;
    // Turning the photo a quarter to the left turns the crop box with it.
    const k = c.crop;
    return { rotate: ((c.rotate + 270) % 360) as MarkupRotation, crop: { x: k.y, y: 1 - k.x - k.w, w: k.h, h: k.w } };
  });

  const save = async () => {
    if (!img) return;
    setSaving(true);
    try {
      let res: Response;
      const markup: Markup = { v: 2, shapes, rotate: frame.rotate, crop: isFull(frame.crop) ? null : frame.crop };
      if (!markupChangesPhoto(markup)) {
        res = await fetch(`/api/photos/${photo.id}/markup`, { method: 'DELETE', credentials: 'same-origin' });
      } else {
        const { fw, fh } = frameSize(img.naturalWidth, img.naturalHeight, frame);
        const out = document.createElement('canvas');
        out.width = fw; out.height = fh;
        const ctx = out.getContext('2d')!;
        drawFrame(ctx, img, frame, fw, fh);
        drawShapes(ctx, shapes, fw, fh);
        const jpeg = await toJpeg(out, 0.85);
        res = await fetch(`/api/photos/${photo.id}/markup`, {
          method: 'PUT', credentials: 'same-origin', headers: { 'Content-Type': 'application/octet-stream' },
          body: new Blob([frameHeader({ markup, parts: [{ name: 'annotated', type: 'image/jpeg', size: jpeg.size }] }) as BlobPart, jpeg]),
        });
      }
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new ApiError(res.status, data.error ?? 'The drawing was not saved.');
      toast({ title: markupChangesPhoto(markup) ? 'Markup saved' : 'Markup removed' });
      onSaved(data as PhotoView);
    } catch (err) {
      toast({ title: 'Not saved', description: err instanceof Error ? err.message : 'Something went wrong.', variant: 'destructive' });
    } finally {
      setSaving(false);
    }
  };

  const iconBtn = 'inline-flex size-10 shrink-0 items-center justify-center rounded-full text-white/90 hover:bg-white/15 active:bg-white/25 disabled:opacity-35 [&_svg]:size-[20px]';
  const textBtn = 'inline-flex h-9 shrink-0 items-center rounded-full px-3 text-[15px] font-semibold disabled:opacity-40';
  return (
    <div data-covers-bar="" className="fixed inset-0 z-[110] flex select-none flex-col bg-black text-white" style={{ paddingTop: 'env(safe-area-inset-top)', paddingBottom: 'env(safe-area-inset-bottom)' }} data-testid="markup-editor">
      {/* Top: Cancel, undo and redo, Save. While cropping: the crop's own Cancel and Done. */}
      <div className="flex h-12 shrink-0 items-center gap-1 px-2">
        {cropping ? (
          <>
            <button className={cn(textBtn, 'text-white/90')} onClick={() => setCropping(null)} data-testid="button-crop-cancel">Cancel</button>
            <div className="flex-1 text-center text-[15px] font-semibold">Crop</div>
            <button className={cn(textBtn, 'text-[#facc15]')} onClick={doneCrop} data-testid="button-crop-done">Done</button>
          </>
        ) : (
          <>
            <button className={cn(textBtn, 'text-white/90')} onClick={onClose} aria-label="Cancel markup" data-testid="button-markup-cancel">Cancel</button>
            <div className="flex flex-1 items-center justify-center gap-1">
              <button className={iconBtn} disabled={!shapes.length} onClick={() => { setRedo((r) => [...r, shapes[shapes.length - 1]!]); setShapes((s) => s.slice(0, -1)); }} aria-label="Undo" data-testid="button-markup-undo"><Undo2 /></button>
              <button className={iconBtn} disabled={!redo.length} onClick={() => { setShapes((s) => [...s, redo[redo.length - 1]!]); setRedo((r) => r.slice(0, -1)); }} aria-label="Redo" data-testid="button-markup-redo"><Redo2 /></button>
              <button className={iconBtn} disabled={!shapes.length} onClick={() => { if (window.confirm('Remove every drawing on this photo?')) { setRedo([]); setShapes([]); } }} aria-label="Clear all" data-testid="button-markup-clear"><Trash2 /></button>
            </div>
            <button className={cn(textBtn, 'bg-brand text-white')} onClick={save} disabled={saving || !img} data-testid="button-markup-save">{saving ? 'Saving…' : 'Save'}</button>
          </>
        )}
      </div>

      <div ref={area} className="relative mx-3 flex min-h-0 flex-1 items-center justify-center overflow-hidden">
        {!img && <p className="text-sm text-white/70">Loading…</p>}
        {img && box.w > 0 && (
          <div className="relative" style={{ width: box.w, height: box.h }} data-testid="markup-stage" data-rotate={frame.rotate} data-cropped={!isFull(frame.crop) || undefined}>
            <canvas ref={base} className="absolute inset-0 size-full" />
            <canvas
              ref={cv} className="absolute inset-0 size-full" style={{ touchAction: 'none', cursor: tool === 'text' ? 'text' : 'crosshair' }}
              onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} data-testid="markup-canvas" data-shapes={shapes.length}
            />
            {cropping && <CropBox crop={cropping.crop} onChange={(crop) => setCropping((c) => (c ? { ...c, crop } : c))} />}
            {textAt && (
              <div className="absolute z-10 flex gap-1" style={{ left: `${Math.min(textAt.x * 100, 50)}%`, top: `${Math.min(textAt.y * 100, 85)}%` }}>
                <input
                  autoFocus value={text} onChange={(e) => setText(e.target.value)} maxLength={200} placeholder="Label"
                  onKeyDown={(e) => { if (e.key === 'Enter') addText(); if (e.key === 'Escape') setTextAt(null); }}
                  className="h-9 w-40 rounded-lg border border-white/40 bg-black/75 px-2 text-base text-white outline-none" style={{ color }} data-testid="input-markup-text"
                />
                <button className="h-9 rounded-lg bg-brand px-3 text-[14px] font-semibold text-white" onClick={addText} data-testid="button-markup-text-add">Add</button>
              </div>
            )}
          </div>
        )}
      </div>

      {cropping ? (
        <div className="flex shrink-0 items-center justify-center gap-6 px-3 py-3">
          <button className="flex flex-col items-center gap-0.5 text-[11px] text-white/85" onClick={rotateLeft} data-testid="button-rotate">
            <span className="inline-flex size-10 items-center justify-center rounded-full bg-white/10"><RotateCcw className="size-[20px]" /></span>Rotate
          </button>
          <button className="flex flex-col items-center gap-0.5 text-[11px] text-white/85 disabled:opacity-40" disabled={cropping.rotate === 0 && isFull(cropping.crop)} onClick={() => setCropping({ rotate: 0, crop: FULL })} data-testid="button-crop-reset">
            <span className="inline-flex size-10 items-center justify-center rounded-full bg-white/10 text-[12px] font-semibold">1:1</span>Reset
          </button>
        </div>
      ) : (
        <div className="shrink-0 space-y-1 px-2 pb-2 pt-2">
          <div className="no-scrollbar flex items-center justify-center gap-0.5 overflow-x-auto">
            {TOOLS.map((t) => (
              <button key={t.key} className={cn(iconBtn, tool === t.key && 'bg-white text-black hover:bg-white')} onClick={() => setTool(t.key)} aria-label={t.label} aria-pressed={tool === t.key} title={t.label} data-testid={`tool-${t.key}`}>
                <t.icon />
              </button>
            ))}
            <span className="mx-1 h-6 w-px shrink-0 bg-white/20" />
            <button className={iconBtn} onClick={startCrop} disabled={!img} aria-label="Crop and rotate" title="Crop and rotate" data-testid="tool-crop"><Crop /></button>
          </div>
          <div className="no-scrollbar flex items-center justify-center gap-0.5 overflow-x-auto">
            {MARKUP_COLORS.map((c, i) => (
              <button
                key={c} onClick={() => setColor(c)} aria-label={COLOR_NAMES[i]} aria-pressed={color === c} data-testid={`color-${i}`}
                className="inline-flex size-9 shrink-0 items-center justify-center rounded-full"
              >
                <span className={cn('size-[22px] rounded-full border border-white/40 transition-transform', color === c && 'scale-110 ring-2 ring-white ring-offset-2 ring-offset-black')} style={{ background: c }} />
              </button>
            ))}
            <span className="mx-1 h-6 w-px shrink-0 bg-white/20" />
            {MARKUP_WIDTHS.map((_, i) => (
              <button key={i} onClick={() => setSize(i)} aria-label={SIZE_NAMES[i]} aria-pressed={size === i} data-testid={`size-${i}`} className={cn('inline-flex size-9 shrink-0 items-center justify-center rounded-full', size === i && 'bg-white/20')}>
                <span className="rounded-full" style={{ width: 4 + i * 4, height: 4 + i * 4, background: color }} />
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

/** The crop box: drag a corner to resize, drag inside to move. Values are fractions of the turned photo. */
function CropBox({ crop, onChange }: { crop: MarkupCrop; onChange: (c: MarkupCrop) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const drag = useRef<{ kind: 'move' | 'nw' | 'ne' | 'sw' | 'se'; x: number; y: number; start: MarkupCrop } | null>(null);
  const MIN = 0.08;
  const begin = (kind: NonNullable<typeof drag.current>['kind']) => (e: React.PointerEvent) => {
    e.stopPropagation();
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    drag.current = { kind, x: e.clientX, y: e.clientY, start: crop };
  };
  const moveIt = (e: React.PointerEvent) => {
    const d = drag.current;
    const host = ref.current?.parentElement;
    if (!d || !host) return;
    const r = host.getBoundingClientRect();
    const dx = (e.clientX - d.x) / r.width; const dy = (e.clientY - d.y) / r.height;
    let { x, y, w, h } = d.start;
    if (d.kind === 'move') { x = Math.min(1 - w, Math.max(0, x + dx)); y = Math.min(1 - h, Math.max(0, y + dy)); }
    else {
      const right = x + w; const bottom = y + h;
      if (d.kind.includes('w')) x = Math.min(right - MIN, Math.max(0, x + dx));
      if (d.kind.includes('e')) w = Math.min(1 - x, Math.max(MIN, w + dx)); else w = right - x;
      if (d.kind.includes('n')) y = Math.min(bottom - MIN, Math.max(0, y + dy));
      if (d.kind.includes('s')) h = Math.min(1 - y, Math.max(MIN, h + dy)); else h = bottom - y;
    }
    onChange({ x, y, w, h });
  };
  const end = () => { drag.current = null; };
  const corner = 'absolute size-7 touch-none';
  const pct = (n: number) => `${n * 100}%`;
  return (
    <div ref={ref} className="absolute inset-0" style={{ touchAction: 'none' }} data-testid="crop-box" data-crop={`${crop.x.toFixed(3)},${crop.y.toFixed(3)},${crop.w.toFixed(3)},${crop.h.toFixed(3)}`}>
      {/* The part cut away is dimmed. */}
      <div className="pointer-events-none absolute inset-0 bg-black/55" style={{ clipPath: `polygon(0 0, 100% 0, 100% 100%, 0 100%, 0 0, ${pct(crop.x)} ${pct(crop.y)}, ${pct(crop.x)} ${pct(crop.y + crop.h)}, ${pct(crop.x + crop.w)} ${pct(crop.y + crop.h)}, ${pct(crop.x + crop.w)} ${pct(crop.y)}, ${pct(crop.x)} ${pct(crop.y)})` }} />
      <div
        className="absolute cursor-move border border-white/90" style={{ left: pct(crop.x), top: pct(crop.y), width: pct(crop.w), height: pct(crop.h) }}
        onPointerDown={begin('move')} onPointerMove={moveIt} onPointerUp={end} onPointerCancel={end} data-testid="crop-area"
      >
        {/* Thirds, as in Photos. */}
        <div className="pointer-events-none absolute inset-0 grid grid-cols-3 grid-rows-3">
          {Array.from({ length: 9 }, (_, i) => <span key={i} className="border-[0.5px] border-white/25" />)}
        </div>
        {(['nw', 'ne', 'sw', 'se'] as const).map((k) => (
          <span
            key={k} onPointerDown={begin(k)} onPointerMove={moveIt} onPointerUp={end} onPointerCancel={end} data-testid={`crop-handle-${k}`}
            className={cn(corner, k.includes('n') ? '-top-1.5' : '-bottom-1.5', k.includes('w') ? '-left-1.5' : '-right-1.5', k === 'nw' || k === 'se' ? 'cursor-nwse-resize' : 'cursor-nesw-resize')}
          >
            <span className={cn('absolute size-5 border-white', k.includes('n') ? 'top-1 border-t-[3px]' : 'bottom-1 border-b-[3px]', k.includes('w') ? 'left-1 border-l-[3px]' : 'right-1 border-r-[3px]')} />
          </span>
        ))}
      </div>
    </div>
  );
}

const isFull = (c: MarkupCrop) => c.x <= 0.0005 && c.y <= 0.0005 && c.w >= 0.9995 && c.h >= 0.9995;
const r4 = (n: number) => Math.round(n * 10_000) / 10_000;
function roundCrop(c: MarkupCrop): MarkupCrop {
  if (isFull(c)) return FULL;
  const x = r4(Math.max(0, c.x)); const y = r4(Math.max(0, c.y));
  return { x, y, w: r4(Math.min(1 - x, c.w)), h: r4(Math.min(1 - y, c.h)) };
}

/** Keeps the stored drawing small: 4 decimals is under a pixel on a 2560 px photo. */
function round(s: MarkupShape): MarkupShape {
  if (s.t === 'pen') return { ...s, pts: s.pts.map(r4) };
  if (s.t === 'text') return { ...s, x: r4(s.x), y: r4(s.y) };
  return { ...s, x1: r4(s.x1), y1: r4(s.y1), x2: r4(s.x2), y2: r4(s.y2) };
}
