// Markup (PHO-031..036). Navigate, draw and edit individual marks with touch or a mouse. Saving keeps the edit
// as data (the shapes, the turn and the crop, so it can be changed again) and a flattened JPEG made here in the
// browser; that becomes the photo's marked-up copy. The original photo is never changed.
//
// Geometry: the original is turned clockwise by `rotate`, then cut to `crop` (fractions of the turned photo): that
// is the frame. Shapes are fractions of the frame, so text stays upright. Changing the crop or the turn later moves
// the shapes with the photo (remapShapes).
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type * as React from 'react';
import { ArrowUpRight, Check, Circle, Crop, Highlighter, LayoutGrid, Minus, Pencil, Plus, Redo2, RotateCcw, RotateCw, Square, Trash2, Type, Undo2, X } from 'lucide-react';
import {
  MARKUP_COLORS, MARKUP_WIDTHS, frameHeader, markupChangesPhoto, markupSchema, type Markup, type MarkupCrop, type MarkupRotation, type MarkupShape, type PhotoView,
} from '@shared/photos';
import { useToast } from '@/hooks/use-toast';
import { ApiError, get } from '@/lib/api';
import { cn } from '@/lib/utils';
import { darkControlClass } from '@/components/ui/kit-styles';
import { Textarea } from '@/components/ui/textarea';
import { Button } from '@/components/ui/button';
import { LayoutRow } from '@/components/ui/layout-stack';
import { Dictation } from './Dictation';
import { toJpeg } from './prepare';
import { DEVICE_MAP } from '@shared/layout/devices';
import { MarkupIconPicker } from './MarkupIcons';
import { drawShapes, drawSelection, fitLabel, hitTest, moveShape, transformShape } from './markupShapes';
import { drawFrame, frameSize, FULL, markupFrame, renderMarkup, type Frame } from './markupRender';
import { useMarkupView } from './useMarkupView';

type Tool = 'highlighter' | 'pen' | 'arrow' | 'line' | 'rect' | 'circle' | 'text';
const TOOLS: Array<{ key: Tool | 'icons'; label: string; icon: typeof Pencil }> = [
  { key: 'pen', label: 'Pen', icon: Pencil }, { key: 'highlighter', label: 'Highlighter', icon: Highlighter }, { key: 'arrow', label: 'Arrow', icon: ArrowUpRight }, { key: 'line', label: 'Line', icon: Minus },
  { key: 'rect', label: 'Box', icon: Square }, { key: 'circle', label: 'Circle', icon: Circle }, { key: 'icons', label: 'Floor plan icons', icon: LayoutGrid }, { key: 'text', label: 'Text', icon: Type },
];
const COLOR_NAMES = ['Red', 'Yellow', 'Green', 'Blue', 'White', 'Black'];
const SIZE_NAMES = ['Thin', 'Medium', 'Thick'];

// ---------- Geometry ----------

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

/** Moves shapes drawn on one frame onto another (after a new crop or turn), keeping their size on the photo. */
export function remapShapes(shapes: MarkupShape[], from: Frame, to: Frame, w: number, h: number): MarkupShape[] {
  // Shapes that end up far outside the new frame are kept (a later, wider crop shows them again) but held within
  // the range the server accepts.
  const lim = (n: number) => Math.min(2, Math.max(-1, n));
  const m = (x: number, y: number) => { const q = origToFrame(frameToOrig({ x, y }, from), to); return { x: lim(q.x), y: lim(q.y) }; };
  const a = frameSize(w, h, from); const b = frameSize(w, h, to);
  const k = Math.max(a.fw, a.fh) / Math.max(b.fw, b.fh);
  return shapes.map((s) => {
    const sw = Math.min(s.t === 'icon' ? 0.5 : 0.1, s.w * k);
    if ('pts' in s) {
      const pts: number[] = [];
      for (let i = 0; i + 1 < s.pts.length; i += 2) { const q = m(s.pts[i]!, s.pts[i + 1]!); pts.push(q.x, q.y); }
      return round({ ...s, w: sw, pts });
    }
    if (s.t === 'text' || s.t === 'icon') { const q = m(s.x, s.y); return round({ ...s, w: sw, x: q.x, y: q.y }); }
    const p1 = m(s.x1, s.y1); const p2 = m(s.x2, s.y2);
    return round({ ...s, w: sw, x1: p1.x, y1: p1.y, x2: p2.x, y2: p2.y });
  });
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

type EditorProps = { onClose: () => void; canPublish?: boolean } & (
  | { photo: PhotoView; onSaved: (p: PhotoView, publish: boolean) => void }
  | { image: HTMLImageElement; markup?: Markup; onApply: (markup: Markup | undefined, publish: boolean) => void }
);

export function MarkupEditor(props: EditorProps) {
  const { onClose } = props;
  const photo = 'photo' in props ? props.photo : undefined;
  const draftMarkup = 'markup' in props ? props.markup : undefined;
  const { toast } = useToast();
  const [img, setImg] = useState<HTMLImageElement | null>('image' in props ? props.image : null);
  const [shapes, setShapes] = useState<MarkupShape[]>(draftMarkup?.shapes ?? []);
  const [undo, setUndo] = useState<MarkupShape[][]>([]);
  const [redo, setRedo] = useState<MarkupShape[][]>([]);
  const [selected, select] = useState(-1);
  const selectedShape = shapes[selected];
  const [picking, setPicking] = useState(false);
  const [frame, setFrame] = useState<Frame>(() => markupFrame(draftMarkup));
  const [cropping, setCropping] = useState<Frame | null>(null);
  const [tool, setTool] = useState<Tool | null>(null);
  const [color, setColor] = useState<string>(MARKUP_COLORS[0]);
  const [size, setSize] = useState(1);
  const [textAt, setTextAt] = useState<(Pt & { height: number }) | null>(null);
  const [text, setText] = useState('');
  const [listening, setListening] = useState(false);
  const [speechStatus, setSpeechStatus] = useState('');
  const [tooLarge, setTooLarge] = useState(false);
  useEffect(() => setTooLarge(false), [shapes]);
  const [saving, setSaving] = useState(false);
  const area = useRef<HTMLDivElement>(null);
  const base = useRef<HTMLCanvasElement>(null);
  const cv = useRef<HTMLCanvasElement>(null);
  const draft = useRef<MarkupShape | null>(null);
  const drag = useRef<{ index: number; start: Pt } | null>(null);
  const editor = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const [highlightColor, setHighlightColor] = useState<string>(MARKUP_COLORS[1]);
  const ink = tool === 'highlighter' ? highlightColor : color;
  useLayoutEffect(() => {
    if (!textAt) setSpeechStatus('');
    if (textAt) input.current?.focus({ preventScroll: true });
  }, [textAt]);

  // The original (≤ 2560 px) is drawn under the shapes and used for the saved copy; the saved edit is loaded too.
  useEffect(() => {
    if (!photo) return; // Camera drafts already have the local image and any edits.
    let live = true;
    Promise.all([loadImage(photo.urls.original), get<{ markup: Markup | null }>(`/api/photos/${photo.id}`)])
      .then(([i, d]) => {
        if (!live) return;
        setImg(i);
        setShapes(d.markup?.shapes ?? []);
        setFrame(markupFrame(d.markup));
      })
      .catch((err) => { toast({ title: 'Cannot mark up this photo', description: err instanceof Error ? err.message : '', variant: 'destructive' }); onClose(); });
    return () => { live = false; };
  }, [photo?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  // Drawing shows the frame; cropping shows the whole turned photo with the crop box over it.
  const shown: Frame = cropping ? { rotate: cropping.rotate, crop: FULL } : frame;
  const dims = img ? frameSize(img.naturalWidth, img.naturalHeight, shown) : { fw: 0, fh: 0, rw: 0, rh: 0 };
  const box = useFit(area, dims.fw, dims.fh);
  const nav = useMarkupView(area, box, !!img && !cropping && !textAt && !picking && !saving,
    selectedShape ? factor => transform(factor) : null);
  const { x: panX, y: panY, zoom, angle } = nav.view;
  const { at } = nav;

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
    if (cropping) return;
    const marks = draft.current ? shapes.slice() : shapes;
    if (draft.current) marks[drag.current?.index ?? marks.length] = draft.current;
    drawShapes(ctx, marks, c.width, c.height);
    const active = draft.current && drag.current ? drag.current.index : selected;
    if (marks[active]) drawSelection(ctx, marks[active], c.width, c.height, dpr / zoom);
  };
  useEffect(redraw); // after every render

  // History shares immutable shapes. A whole drag or stroke becomes a single undo step.
  const commit = (next: MarkupShape[], index = -1) => {
    setUndo([...undo.slice(-99), shapes]);
    setRedo([]);
    setShapes(next);
    select(index);
  };
  const step = (back: boolean) => {
    const stack = back ? undo : redo;
    if (!stack.length) return;
    (back ? setRedo : setUndo)([...(back ? redo : undo), shapes]);
    (back ? setUndo : setRedo)(stack.slice(0, -1));
    setShapes(stack[stack.length - 1]);
    select(-1);
  };
  const remove = () => commit(shapes.filter((_, i) => i !== selected));
  const change = (shape: MarkupShape, index = selected) => commit(shapes.map((s, i) => i === index ? round(shape) : s), index);
  const transformed = (factor: number, degrees: number) => {
    const c = cv.current!;
    return transformShape(c.getContext('2d')!, selectedShape, c.width, c.height, factor, degrees);
  };
  const transform = (factor: number, degrees = 0) => change(transformed(factor, degrees));
  const labelScale = selectedShape?.t === 'icon' ? selectedShape.labelScale ?? 1 : 1;
  const resizeLabel = (delta: number) => {
    if (selectedShape.t === 'icon') change({ ...selectedShape, labelScale: Math.min(2, Math.max(0.5, labelScale + delta)) });
  };
  const width = MARKUP_WIDTHS[size]!;
  const cancelDraft = () => {
    drag.current = null;
    draft.current = null;
    redraw();
  };
  const down = (e: React.PointerEvent) => {
    const c = cv.current;
    if (!c || textAt || cropping || picking || saving || e.button !== 0) return;
    const mode = nav.down(e);
    if (mode === 'ignore') return;
    if (mode === 'pinch') {
      cancelDraft();
      if (selectedShape) drag.current = { index: selected, start: at(e.clientX, e.clientY) };
      return;
    }
    const p = at(e.clientX, e.clientY);
    if (!tool) {
      const tolerance = (e.pointerType === 'mouse' ? 6 : 12) * c.width / (box.w * zoom);
      const index = e.target === c ? hitTest(c.getContext('2d')!, shapes, c.width, c.height, p.x * c.width, p.y * c.height, tolerance) : -1;
      // Wait for release to switch or clear the selection. Either finger of a pinch
      // can land outside a small mark, including in the margins of the photo.
      if (index < 0 && !selectedShape) nav.startPan();
      else drag.current = { index, start: p };
      return;
    }
    if (e.target !== c) { nav.startPan(); return; }
    if (tool === 'text') return;
    draft.current = tool === 'pen' || tool === 'highlighter'
      ? { t: tool, c: ink, w: tool === 'highlighter' ? width * 5 : width, pts: [p.x, p.y] }
      : { t: tool, c: ink, w: width, x1: p.x, y1: p.y, x2: p.x, y2: p.y };
    redraw();
  };
  const move = (e: React.PointerEvent) => {
    const gesture = nav.move(e);
    if (gesture) {
      if (gesture !== true && selectedShape) {
        draft.current = transformed(gesture.factor, gesture.degrees);
        redraw();
      }
      return;
    }
    const d = draft.current;
    const p = at(e.clientX, e.clientY);
    if (drag.current) {
      const { index, start } = drag.current;
      if (index < 0) return;
      draft.current = moveShape(shapes[index], p.x - start.x, p.y - start.y);
    } else if (d && 'pts' in d) {
      if (d.pts.length < 19_998) d.pts.push(p.x, p.y);
    } else if (d && 'x2' in d) { d.x2 = p.x; d.y2 = p.y; }
    else return;
    redraw();
  };
  const up = (e: React.PointerEvent) => {
    const mode = nav.up(e);
    if (mode === 'ignore' || cropping || textAt || picking || saving || !cv.current) return;
    if (e.type === 'pointercancel') { cancelDraft(); return; }
    if (tool === 'text') {
      setTextAt({ ...at(e.clientX, e.clientY), height: editor.current!.offsetHeight });
      setText('');
      return;
    }
    const d = draft.current;
    const index = drag.current?.index;
    drag.current = null;
    draft.current = null;
    if (index !== undefined) {
      if (d) change(d, index);
      else if (mode === 'single') select(index);
      return;
    }
    if (!d) return;
    if ('x2' in d && Math.hypot(d.x2 - d.x1, d.y2 - d.y1) < 0.01) { redraw(); return; }
    commit([...shapes, round(d)]);
  };
  const insert = (s: MarkupShape) => {
    const c = cv.current!;
    commit([...shapes, round(fitLabel(c.getContext('2d')!, s, c.width, c.height))], shapes.length);
    setTool(null);
  };
  const addText = () => {
    if (!textAt || !text.trim()) return;
    insert({ t: 'text', c: color, w: width, x: textAt.x, y: textAt.y, text: text.trim() });
    setTextAt(null);
  };
  const addIcon = (key: string) => {
    const r = area.current!.getBoundingClientRect();
    const p = at(r.left + r.width / 2, r.top + r.height / 2);
    insert({ t: 'icon', key, c: DEVICE_MAP[key].color, w: 0.11, ...p });
    setPicking(false);
  };
  const choose = (key: Tool | 'icons') => {
    select(-1);
    if (key === 'icons') { setTool(null); setPicking(true); }
    else setTool(tool === key ? null : key);
  };

  // Crop and rotate: the turn and the box are drafts until Done, which moves the shapes with the photo.
  const startCrop = () => { nav.reset(); select(-1); setTool(null); setCropping({ ...frame }); };
  const doneCrop = () => {
    if (!cropping || !img) return;
    const next = { rotate: cropping.rotate, crop: roundCrop(cropping.crop) };
    // A mark often appears in many undo steps. Convert its geometry only once.
    const originals = [...new Set([...shapes, ...undo.flat(), ...redo.flat()])];
    const moved = remapShapes(originals, frame, next, img.naturalWidth, img.naturalHeight);
    const mapped = new Map(originals.map((shape, i) => [shape, moved[i]]));
    const convert = (marks: MarkupShape[]) => marks.map(shape => mapped.get(shape)!);
    setShapes(convert(shapes));
    const remap = (stack: MarkupShape[][]) => stack.map(convert);
    setUndo(remap);
    setRedo(remap);
    setFrame(next);
    setCropping(null);
  };
  const rotateLeft = () => setCropping((c) => {
    if (!c) return c;
    // Turning the photo a quarter to the left turns the crop box with it.
    const k = c.crop;
    return { rotate: ((c.rotate + 270) % 360) as MarkupRotation, crop: { x: k.y, y: 1 - k.x - k.w, w: k.h, h: k.w } };
  });

  const save = async (publish = false) => {
    if (!img) return;
    const markup: Markup = { v: 2, shapes, rotate: frame.rotate, crop: isFull(frame.crop) ? null : frame.crop };
    if ('onApply' in props) {
      // The upload's 64 kB JSON header also needs room for a 2,000-character
      // caption (up to 12 kB escaped) and file details. Keep rejected drafts editable.
      if (frameHeader(markup).length > 50_000 || !markupSchema.safeParse(markup).success) {
        setTooLarge(true);
        return;
      }
      props.onApply(markupChangesPhoto(markup) ? markup : undefined, publish);
      return;
    }
    const { photo, onSaved } = props;
    setSaving(true);
    try {
      let res: Response;
      if (!markupChangesPhoto(markup)) {
        res = await fetch(`/api/photos/${photo.id}/markup`, { method: 'DELETE', credentials: 'same-origin' });
      } else {
        const out = document.createElement('canvas');
        renderMarkup(out, img, markup);
        const jpeg = await toJpeg(out, 0.85);
        res = await fetch(`/api/photos/${photo.id}/markup`, {
          method: 'PUT', credentials: 'same-origin', headers: { 'Content-Type': 'application/octet-stream' },
          body: new Blob([frameHeader({ markup, parts: [{ name: 'annotated', type: 'image/jpeg', size: jpeg.size }] }) as BlobPart, jpeg]),
        });
      }
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new ApiError(res.status, data.error ?? 'The drawing was not saved.');
      onSaved(data as PhotoView, publish);
    } catch (err) {
      toast({ title: 'Not saved', description: err instanceof Error ? err.message : 'Something went wrong.', variant: 'destructive' });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div ref={editor} data-covers-bar="" className="fixed inset-0 z-[110] flex select-none flex-col overflow-hidden bg-black text-white"
      style={{ height: textAt?.height, top: textAt ? 'var(--vv-top, 0px)' : undefined, paddingBottom: 'env(safe-area-inset-bottom)' }} data-testid="markup-editor">
      {/* Top: Cancel, undo and redo, Save. While cropping: the crop's own Cancel and Done. */}
      <div className={cn("top-row flex gap-1 px-2", textAt && "invisible")}>
        {cropping ? (
          <>
            <Button type="button" variant="media" className="shrink-0" onClick={() => setCropping(null)} data-testid="button-crop-cancel">Cancel</Button>
            <div className="flex-1 text-center text-[15px] font-semibold">Crop</div>
            <Button type="button" variant="media" className="shrink-0" onClick={doneCrop} data-testid="button-crop-done">Done</Button>
          </>
        ) : (
          <>
            <Button type="button" surface="media-tool" autoFocus disabled={saving} onClick={onClose}
              aria-label="Cancel markup" data-testid="button-markup-cancel"><X /></Button>
            <div className="flex flex-1 items-center justify-center gap-1">
              <Button type="button" surface="media-tool" disabled={!undo.length} onClick={() => step(true)} aria-label="Undo" data-testid="button-markup-undo"><Undo2 /></Button>
              <Button type="button" surface="media-tool" disabled={!redo.length} onClick={() => step(false)} aria-label="Redo" data-testid="button-markup-redo"><Redo2 /></Button>
              <Button type="button" surface="media-tool" disabled={!shapes.length} onClick={() => { if (window.confirm('Remove every drawing on this photo?')) { commit([]); } }} aria-label="Clear all" data-testid="button-markup-clear"><Trash2 /></Button>
            </div>
            <LayoutRow wrap={false} space="group" className="shrink-0">
              {props.canPublish && <Button type="button" surface="media-command" disabled={saving || !img}
                onClick={() => void save(true)} data-testid="button-markup-publish"
                aria-label="Save markup and publish to project notes">Publish</Button>}
              <Button type="button" onClick={() => void save()} disabled={saving || !img}
                aria-busy={saving} data-testid="button-markup-save">{photo ? 'Save' : 'Done'}</Button>
            </LayoutRow>
          </>
        )}
      </div>

      {tooLarge && <p role="alert" className="px-4 py-1 text-center text-sm text-yellow-300">
        Too much markup to save. Undo a stroke or remove a mark and try again.
      </p>}
      <div ref={area} className="relative mx-3 flex min-h-0 flex-1 touch-none items-center justify-center overflow-hidden"
        onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up}>
        {!img && <p className="text-sm text-white/70">Loading…</p>}
        {img && box.w > 0 && (
          <div className="relative" style={{ width: box.w, height: box.h, transform: `translate(${panX}px, ${panY}px) scale(${zoom}) rotate(${angle}rad)` }} data-testid="markup-stage" data-rotate={frame.rotate} data-cropped={!isFull(frame.crop) || undefined}>
            <canvas ref={base} className="absolute inset-0 size-full" />
            <canvas
              ref={cv} className="absolute inset-0 size-full" style={{ touchAction: 'none', cursor: !tool ? 'grab' : tool === 'text' ? 'text' : 'crosshair' }}
              data-testid="markup-canvas" data-shapes={shapes.length}
            />
            {cropping && <CropBox crop={cropping.crop} onChange={(crop) => setCropping((c) => (c ? { ...c, crop } : c))} />}
          </div>
        )}
        {!cropping && (zoom !== 1 || !!angle || !!panX || !!panY) && (
          <Button type="button" size="sm" variant="media" className="absolute bottom-2 left-2"
            onPointerDown={e => e.stopPropagation()} onPointerUp={e => e.stopPropagation()}
            onClick={nav.reset} aria-label="Reset zoom, rotation and position" data-testid="button-markup-fit">{Math.round(zoom * 100)}% · Fit</Button>
        )}
      </div>

      {cropping ? (
        <div className="flex shrink-0 items-center justify-center gap-6 px-3 py-3">
          <Button surface="crop-caption" type="button" onClick={rotateLeft} data-testid="button-rotate">
            <span><RotateCcw /></span>Rotate
          </Button>
          <Button surface="crop-caption" type="button" disabled={cropping.rotate === 0 && isFull(cropping.crop)} onClick={() => setCropping({ rotate: 0, crop: FULL })} data-testid="button-crop-reset">
            <span className="text-label font-semibold">1:1</span>Reset
          </Button>
        </div>
      ) : (
        <div inert={!!textAt} className="shrink-0 space-y-1 px-1 py-2">
          <div className="mx-auto flex max-w-[400px] items-center justify-evenly">
            {TOOLS.map((t) => (
              <Button surface="media-tool" type="button" key={t.key} className={cn('w-[11%] max-w-10', tool === t.key && 'bg-white text-black hover:bg-white')}
                onClick={() => choose(t.key)} disabled={!box.w} aria-label={t.label} aria-pressed={tool === t.key} title={t.label} data-testid={`tool-${t.key}`}>
                <t.icon />
              </Button>
            ))}
            <Button surface="media-tool" type="button" className="w-[11%] max-w-10" onClick={startCrop} disabled={!img} aria-label="Crop and rotate" title="Crop and rotate" data-testid="tool-crop"><Crop /></Button>
          </div>
          <div className="mx-auto flex h-10 max-w-[390px] items-center justify-evenly max-[340px]:[&_button]:max-w-9">
            {selectedShape ? (
              <>
                <Button surface="media-tool" type="button" onClick={() => transform(1 / 1.2)} aria-label="Make smaller" title="Make smaller" data-testid="button-markup-smaller"><Minus /></Button>
                <Button surface="media-tool" type="button" onClick={() => transform(1.2)} aria-label="Make larger" title="Make larger" data-testid="button-markup-larger"><Plus /></Button>
                {selectedShape.t === 'icon' && (
                  <div className="flex items-center rounded-full bg-white/10">
                    <Button surface="media-tool" type="button" className="text-sm font-semibold" disabled={labelScale <= 0.5} onClick={() => resizeLabel(-0.25)}
                      aria-label="Make icon label smaller" title="Smaller label" data-testid="button-markup-label-smaller">A−</Button>
                    <Button surface="media-tool" type="button" className="text-lg font-semibold" disabled={labelScale >= 2} onClick={() => resizeLabel(0.25)}
                      aria-label="Make icon label larger" title="Larger label" data-testid="button-markup-label-larger">A+</Button>
                  </div>
                )}
                <Button surface="media-tool" type="button" onClick={() => transform(1, -15)} aria-label="Rotate selection left" title="Rotate left" data-testid="button-markup-rotate-left"><RotateCcw /></Button>
                {selectedShape.t !== 'icon' && <span className="w-10 text-center text-xs tabular-nums">{Math.round(selectedShape.angle ?? 0)}°</span>}
                <Button surface="media-tool" type="button" onClick={() => transform(1, 15)} aria-label="Rotate selection right" title="Rotate right" data-testid="button-markup-rotate-right"><RotateCw /></Button>
                <Button surface="media-tool" type="button" className="bg-red-500/20 text-red-400" onClick={remove} aria-label="Delete selected" title="Delete selected" data-testid="button-markup-delete"><Trash2 /></Button>
                <Button surface="media-tool" type="button" className="bg-white/15" onClick={() => select(-1)} aria-label="Done editing selection" title="Done" data-testid="button-markup-done"><Check /></Button>
              </>
            ) : tool ? (
              <>
                {MARKUP_COLORS.map((c, i) => (
                  <Button surface="media-option" type="button" key={c} onClick={() => tool === 'highlighter' ? setHighlightColor(c) : setColor(c)}
                    aria-label={COLOR_NAMES[i]} aria-pressed={ink === c} data-testid={`color-${i}`}
                    className="h-10">
                    <span className={cn('size-[22px] rounded-full border border-white/40', ink === c && 'ring-2 ring-white ring-offset-2 ring-offset-black')} style={{ background: c }} />
                  </Button>
                ))}
                <span className="h-6 w-px bg-white/20" />
                {MARKUP_WIDTHS.map((_, i) => (
                  <Button surface="media-option" type="button" key={i} onClick={() => setSize(i)} aria-label={SIZE_NAMES[i]} aria-pressed={size === i} data-testid={`size-${i}`}
                    className={cn('aspect-square', size === i && 'bg-white/20')}>
                    <span className="rounded-full border border-white/40" style={{ width: 5 + i * 4, height: 5 + i * 4, background: ink }} />
                  </Button>
                ))}
              </>
            ) : (
              <p className="text-center text-[13px] text-white/65">Pinch to zoom · Twist to rotate · Tap a mark to edit</p>
            )}
          </div>
        </div>
      )}
      {/* Keep the stage at its pre-keyboard height. Focus near the visible top even for a tap at the bottom. */}
      {textAt && (
        <div className="absolute inset-0 z-10 overscroll-contain bg-black/40 px-3" style={{ paddingTop: 'calc(var(--top-row-center) - 1.75rem)' }}>
          <div className="mx-auto flex max-w-lg items-start gap-2 rounded-2xl border border-white/20 bg-[#1c1c1e] p-2 pt-[7px] shadow-xl">
            <Button type="button" surface="media-tool" aria-label="Cancel text" onClick={() => setTextAt(null)}><X /></Button>
            <Textarea ref={input} value={text} onChange={e => setText(e.target.value)} rows={3} maxLength={200} placeholder="Add text"
              aria-label="Markup text" onKeyDown={e => { if (e.key === 'Escape') setTextAt(null); }}
              className={cn(darkControlClass, "dark min-h-0 flex-1 resize-none select-text")}
              style={{ maxHeight: 'calc(var(--vv-height, 100dvh) - 48px - var(--control-top))' }} data-testid="input-markup-text" />
            <Dictation value={text} onChange={setText} maxLength={200} onListeningChange={setListening} onStatus={setSpeechStatus} />
            <div className="flex h-10 shrink-0 items-center">
              <Button type="button" disabled={listening || !text.trim()} onClick={addText} data-testid="button-markup-text-add">Add</Button>
            </div>
          </div>
          {speechStatus && <p role="status" className="mx-auto mt-1 max-w-lg rounded-xl bg-black/85 p-2 text-center text-sm">{speechStatus}</p>}
        </div>
      )}
      {picking && <MarkupIconPicker onPick={addIcon} onClose={() => setPicking(false)} />}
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
  if ('pts' in s) return { ...s, pts: s.pts.map(r4) };
  if (s.t === 'text' || s.t === 'icon') return { ...s, x: r4(s.x), y: r4(s.y) };
  return { ...s, x1: r4(s.x1), y1: r4(s.y1), x2: r4(s.x2), y2: r4(s.y2) };
}
