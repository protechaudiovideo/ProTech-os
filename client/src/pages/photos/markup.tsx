// Markup (PHO-031..035): draw on a photo with a pen, arrows, lines, boxes, circles and text in six colors and three
// sizes, with undo/redo and clear, by touch or mouse. Saving keeps the drawing as vector shapes (so it can be edited
// again) and a flattened JPEG made here in the browser; the original photo is never changed.
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ArrowUpRight, Circle, Minus, Pencil, Redo2, Square, Trash2, Type, Undo2, X } from 'lucide-react';
import { MARKUP_COLORS, MARKUP_WIDTHS, frameHeader, type Markup, type MarkupShape, type PhotoView } from '@shared/photos';
import { Button } from '@/components/ui/button';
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

export function MarkupEditor({ photo, onClose, onSaved }: { photo: PhotoView; onClose: () => void; onSaved: (p: PhotoView) => void }) {
  const { toast } = useToast();
  const [img, setImg] = useState<HTMLImageElement | null>(null);
  const [shapes, setShapes] = useState<MarkupShape[]>([]);
  const [redo, setRedo] = useState<MarkupShape[]>([]);
  const [tool, setTool] = useState<Tool>('pen');
  const [color, setColor] = useState<string>(MARKUP_COLORS[0]);
  const [size, setSize] = useState(1);
  const [box, setBox] = useState({ w: 0, h: 0 });
  const [textAt, setTextAt] = useState<{ x: number; y: number } | null>(null);
  const [text, setText] = useState('');
  const [saving, setSaving] = useState(false);
  const area = useRef<HTMLDivElement>(null);
  const cv = useRef<HTMLCanvasElement>(null);
  const draft = useRef<MarkupShape | null>(null);

  // The original (≤ 2560 px) is drawn under the shapes and used for the saved copy; the saved drawing is loaded too.
  useEffect(() => {
    let live = true;
    Promise.all([loadImage(photo.urls.original), get<{ markup: Markup | null }>(`/api/photos/${photo.id}`)])
      .then(([i, d]) => { if (!live) return; setImg(i); setShapes(d.markup?.shapes ?? []); })
      .catch((err) => { toast({ title: 'Cannot mark up this photo', description: err instanceof Error ? err.message : '', variant: 'destructive' }); onClose(); });
    return () => { live = false; };
  }, [photo.id]); // eslint-disable-line react-hooks/exhaustive-deps

  // Fit the photo in the space between the toolbars.
  useLayoutEffect(() => {
    const el = area.current;
    if (!el || !img) return;
    const fit = () => {
      const r = el.getBoundingClientRect();
      const s = Math.min(r.width / img.naturalWidth, r.height / img.naturalHeight);
      setBox({ w: Math.floor(img.naturalWidth * s), h: Math.floor(img.naturalHeight * s) });
    };
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    return () => ro.disconnect();
  }, [img]);

  const redraw = () => {
    const c = cv.current;
    if (!c || !box.w) return;
    const dpr = window.devicePixelRatio || 1;
    if (c.width !== Math.round(box.w * dpr)) { c.width = Math.round(box.w * dpr); c.height = Math.round(box.h * dpr); }
    const ctx = c.getContext('2d')!;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, c.width, c.height);
    drawShapes(ctx, draft.current ? [...shapes, draft.current] : shapes, c.width, c.height);
  };
  useEffect(redraw); // after every render

  const at = (e: React.PointerEvent) => {
    const r = cv.current!.getBoundingClientRect();
    return { x: Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)), y: Math.min(1, Math.max(0, (e.clientY - r.top) / r.height)) };
  };
  const width = MARKUP_WIDTHS[size]!;
  const down = (e: React.PointerEvent) => {
    if (textAt) return;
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

  const save = async () => {
    if (!img) return;
    setSaving(true);
    try {
      let res: Response;
      if (!shapes.length) {
        res = await fetch(`/api/photos/${photo.id}/markup`, { method: 'DELETE', credentials: 'same-origin' });
      } else {
        const out = document.createElement('canvas');
        out.width = img.naturalWidth; out.height = img.naturalHeight;
        const ctx = out.getContext('2d')!;
        ctx.drawImage(img, 0, 0);
        drawShapes(ctx, shapes, out.width, out.height);
        const jpeg = await toJpeg(out, 0.85);
        const markup: Markup = { v: 1, shapes };
        res = await fetch(`/api/photos/${photo.id}/markup`, {
          method: 'PUT', credentials: 'same-origin', headers: { 'Content-Type': 'application/octet-stream' },
          body: new Blob([frameHeader({ markup, parts: [{ name: 'annotated', type: 'image/jpeg', size: jpeg.size }] }) as BlobPart, jpeg]),
        });
      }
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new ApiError(res.status, data.error ?? 'The drawing was not saved.');
      toast({ title: shapes.length ? 'Markup saved' : 'Markup removed' });
      onSaved(data as PhotoView);
    } catch (err) {
      toast({ title: 'Not saved', description: err instanceof Error ? err.message : 'Something went wrong.', variant: 'destructive' });
    } finally {
      setSaving(false);
    }
  };

  const iconBtn = 'inline-flex size-10 shrink-0 items-center justify-center rounded-md text-white hover:bg-white/15 disabled:opacity-40';
  return (
    <div data-covers-bar="" className="fixed inset-0 z-[60] flex flex-col bg-black text-white" style={{ paddingTop: 'env(safe-area-inset-top)', paddingBottom: 'env(safe-area-inset-bottom)' }} data-testid="markup-editor">
      <div className="flex items-center gap-1 px-2 py-2">
        <button className={cn(iconBtn, 'shrink-0')} onClick={onClose} aria-label="Cancel markup" data-testid="button-markup-cancel"><X className="size-5" /></button>
        <div className="no-scrollbar flex min-w-0 flex-1 items-center gap-1 overflow-x-auto">
        {TOOLS.map((t) => (
          <button key={t.key} className={cn(iconBtn, tool === t.key && 'bg-white/25')} onClick={() => setTool(t.key)} aria-label={t.label} aria-pressed={tool === t.key} title={t.label} data-testid={`tool-${t.key}`}>
            <t.icon className="size-5" />
          </button>
        ))}
        <div className="mx-1 h-6 w-px bg-white/20" />
        <button className={iconBtn} disabled={!shapes.length} onClick={() => { setRedo((r) => [...r, shapes[shapes.length - 1]!]); setShapes((s) => s.slice(0, -1)); }} aria-label="Undo" data-testid="button-markup-undo"><Undo2 className="size-5" /></button>
        <button className={iconBtn} disabled={!redo.length} onClick={() => { setShapes((s) => [...s, redo[redo.length - 1]!]); setRedo((r) => r.slice(0, -1)); }} aria-label="Redo" data-testid="button-markup-redo"><Redo2 className="size-5" /></button>
        <button className={iconBtn} disabled={!shapes.length} onClick={() => { setRedo([]); setShapes([]); }} aria-label="Clear all" data-testid="button-markup-clear"><Trash2 className="size-5" /></button>
        </div>
        <Button onClick={save} disabled={saving || !img} className="h-10 shrink-0" data-testid="button-markup-save">{saving ? 'Saving…' : 'Save'}</Button>
      </div>
      <div ref={area} className="relative flex min-h-0 flex-1 items-center justify-center overflow-hidden">
        {!img && <p className="text-sm text-white/70">Loading…</p>}
        {img && box.w > 0 && (
          <div className="relative" style={{ width: box.w, height: box.h }}>
            <img src={img.src} alt="" className="absolute inset-0 size-full select-none" draggable={false} />
            <canvas
              ref={cv} className="absolute inset-0 size-full" style={{ touchAction: 'none', cursor: tool === 'text' ? 'text' : 'crosshair' }}
              onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} data-testid="markup-canvas" data-shapes={shapes.length}
            />
            {textAt && (
              <div className="absolute z-10 flex gap-1" style={{ left: `${Math.min(textAt.x * 100, 55)}%`, top: `${Math.min(textAt.y * 100, 85)}%` }}>
                <input
                  autoFocus value={text} onChange={(e) => setText(e.target.value)} maxLength={200} placeholder="Text"
                  onKeyDown={(e) => { if (e.key === 'Enter') addText(); if (e.key === 'Escape') setTextAt(null); }}
                  className="h-10 w-44 rounded-md border border-white/40 bg-black/70 px-2 text-base text-white outline-none" data-testid="input-markup-text"
                />
                <Button size="sm" className="h-10" onClick={addText} data-testid="button-markup-text-add">Add</Button>
              </div>
            )}
          </div>
        )}
      </div>
      <div className="flex justify-center px-2 py-2">
        <div className="no-scrollbar flex max-w-full items-center gap-0.5 overflow-x-auto">
          {MARKUP_COLORS.map((c, i) => (
            <button
              key={c} onClick={() => setColor(c)} aria-label={COLOR_NAMES[i]} aria-pressed={color === c} data-testid={`color-${i}`}
              className={cn('inline-flex size-10 shrink-0 items-center justify-center rounded-full', color === c && 'ring-2 ring-white')}
            >
              <span className="size-6 rounded-full border border-white/40" style={{ background: c }} />
            </button>
          ))}
          <div className="mx-1 h-6 w-px bg-white/20" />
          {MARKUP_WIDTHS.map((_, i) => (
            <button key={i} onClick={() => setSize(i)} aria-label={SIZE_NAMES[i]} aria-pressed={size === i} data-testid={`size-${i}`} className={cn('inline-flex size-10 shrink-0 items-center justify-center rounded-md', size === i && 'bg-white/25')}>
              <span className="rounded-full bg-white" style={{ width: 4 + i * 5, height: 4 + i * 5 }} />
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}

/** Keeps the stored drawing small: 4 decimals is under a pixel on a 2560 px photo. */
function round(s: MarkupShape): MarkupShape {
  const r = (n: number) => Math.round(n * 10_000) / 10_000;
  if (s.t === 'pen') return { ...s, pts: s.pts.map(r) };
  if (s.t === 'text') return { ...s, x: r(s.x), y: r(s.y) };
  return { ...s, x1: r(s.x1), y1: r(s.y1), x2: r(s.x2), y2: r(s.y2) };
}
