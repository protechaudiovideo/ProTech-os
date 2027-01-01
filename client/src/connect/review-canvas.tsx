import { memo, useEffect, useLayoutEffect, useRef, useState, type PointerEvent } from 'react';
import { MousePointer2 } from 'lucide-react';
import { DeviceLabels } from '@/pages/layout/editor/DeviceLabels';
import type { ViewPeer, ViewPerson, ViewPoint, Viewport, ViewStroke } from '@shared/connect-views';
import { samePage, type ReviewDocument } from './review-document';

const pens = [
  { ink: 'text-brand', dash: undefined },
  { ink: 'text-warn', dash: '10 6' },
  { ink: 'text-ok', dash: '3 5' },
  { ink: 'text-brand-indigo', dash: '10 5 2 5' },
  { ink: 'text-chart-3', dash: '3 5 3 5 12 5' },
  { ink: 'text-chart-4', dash: '6 4' },
  { ink: 'text-brand-sky', dash: '14 4 7 4' },
  { ink: 'text-ink-muted', dash: '8 4 2 4 2 4' },
  { ink: 'text-ink', dash: '18 7' },
];
const pen = (style: number) => pens[style % pens.length]!;
const clamp = (n: number) => Math.max(0, Math.min(1, n));
export const zoomLevel = (n: number) => Math.max(0.1, Math.min(32, n));

export function PenSample({ person }: { person: ViewPerson }) {
  const { ink, dash } = pen(person.style);
  return <svg aria-hidden="true" className={`h-3 w-6 shrink-0 ${ink}`} viewBox="0 0 24 12">
    <path d="M2 6 H22" strokeWidth={3} stroke="currentColor" strokeDasharray={dash} strokeLinecap="round"/>
  </svg>;
}

function Mark({ points, style, author }: { points: ViewPoint[]; style: number; author?: ViewStroke }) {
  const { ink, dash } = pen(style);
  return <polyline data-testid={author ? 'review-stroke' : 'review-draft'} data-user-id={author?.userId}
    points={points.map(p => `${p.x},${p.y}`).join(' ')}
    className={ink} vectorEffect="non-scaling-stroke" stroke="currentColor" strokeDasharray={dash}
    strokeWidth={3} strokeLinecap="round" strokeLinejoin="round" fill="none">
    {author && <title>{author.name}</title>}
  </polyline>;
}

// Use Layout's own collision handling so model numbers remain legible at fit
// zoom. The callouts live under the mark layer and have no editing handles.
const PlanLabels = memo(function PlanLabels({ doc, scale }: { doc: ReviewDocument; scale: number }) {
  if (!doc.plan) return null;
  return <DeviceLabels doc={doc.plan} devices={doc.plan.devices} pageWidth={doc.width}
    view={{ tx: 0, ty: 0, s: scale }} selected={new Set()} legend={doc.legend} editable={false} coarse={false}/>;
});

interface Props {
  doc: ReviewDocument;
  view: Viewport;
  me: ViewPerson;
  strokes: ViewStroke[];
  peers: ViewPeer[];
  preview: ViewPoint[][];
  drawing: boolean;
  busy: boolean;
  navigate: (v: Viewport) => void;
  point: (p: ViewPoint | null) => void;
  draw: (points: ViewPoint[]) => void;
}

type Drag = { id: number; x: number; y: number; start: Viewport; points?: ViewPoint[] };

export function ReviewCanvas({ doc, view, me, strokes, peers, preview, drawing, busy, navigate, point, draw }: Props) {
  const area = useRef<HTMLDivElement>(null);
  const sheet = useRef<HTMLDivElement>(null);
  const active = useRef<Drag | null>(null);
  const [draft, setDraft] = useState<ViewPoint[]>();
  const [{ w, h }, measure] = useState({ w: 0, h: 0 });
  useLayoutEffect(() => {
    const element = area.current!;
    const resize = new ResizeObserver(() => measure({ w: element.clientWidth, h: element.clientHeight }));
    resize.observe(element);
    return () => resize.disconnect();
  }, []);
  useEffect(() => () => point(null), [point]);
  // The center and zoom are page-relative. The PDF bitmap, SVG drawing,
  // remote cursor and strokes all use this same CSS rectangle, never device pixels.
  const fit = Math.min(Math.max(1, w - 32) / doc.width, Math.max(1, h - 32) / doc.height);
  const width = doc.width * fit * view.zoom;
  const height = doc.height * fit * view.zoom;
  const left = w / 2 - width * view.x;
  const top = h / 2 - height * view.y;
  const room = doc.plan?.rooms.find(r => r.id === view.roomId);

  function location(event: PointerEvent) {
    const r = sheet.current!.getBoundingClientRect();
    return { x: (event.clientX - r.left) / r.width, y: (event.clientY - r.top) / r.height };
  }
  function inside({ x, y }: ViewPoint) { return x >= 0 && x <= 1 && y >= 0 && y <= 1; }
  function down(event: PointerEvent<HTMLDivElement>) {
    if (active.current || event.button > 1) return;
    const p = location(event);
    const penDown = drawing && event.button === 0;
    if (penDown && (busy || !inside(p))) return;
    event.currentTarget.focus({ preventScroll: true });
    event.currentTarget.setPointerCapture(event.pointerId);
    active.current = { id: event.pointerId, start: view, x: event.clientX, y: event.clientY, points: penDown ? [p] : undefined };
  }
  function move(event: PointerEvent<HTMLDivElement>) {
    const drag = active.current;
    if (drag && drag.id !== event.pointerId) return;
    const p = location(event);
    point(inside(p) ? p : null);
    if (!drag) return;
    if (!drag.points) {
      if (event.clientX === drag.x && event.clientY === drag.y) return;
      navigate({ ...drag.start,
        x: clamp(drag.start.x - (event.clientX - drag.x) / width),
        y: clamp(drag.start.y - (event.clientY - drag.y) / height) });
    } else {
      const last = drag.points.at(-1)!;
      const next = { x: clamp(p.x), y: clamp(p.y) };
      if (Math.hypot(width * (next.x - last.x), height * (next.y - last.y)) < 1) return;
      // Downsample long continuous runs to retain both ends within the server limit.
      if (drag.points.length >= 2_048) drag.points = drag.points.filter((_, i) => i % 2 === 0);
      drag.points.push(next);
      setDraft(drag.points.slice());
    }
  }
  function end(event: PointerEvent<HTMLDivElement>) {
    const drag = active.current;
    if (drag?.id !== event.pointerId) return;
    if (event.type === 'pointerup') {
      move(event);
      if (drag.points?.length && drag.points.length > 1) draw(drag.points);
    }
    active.current = null;
    setDraft(undefined);
    point(null);
  }
  useEffect(() => {
    const el = area.current!;
    function wheel(event: WheelEvent) {
      event.preventDefault();
      if (active.current) return;
      const rect = el.getBoundingClientRect();
      const zoom = zoomLevel(view.zoom * Math.exp(-event.deltaY * (event.deltaMode ? 0.08 : 0.002)));
      const k = 1 - view.zoom / zoom;
      point(null);
      navigate({ ...view, zoom, x: clamp(view.x + k * (event.clientX - rect.left - rect.width / 2) / width),
        y: clamp(view.y + k * (event.clientY - rect.top - rect.height / 2) / height) });
    }
    el.addEventListener('wheel', wheel, { passive: false });
    return () => el.removeEventListener('wheel', wheel);
  }, [view, width, height, navigate, point]);

  return <div ref={area} data-testid="review-canvas" data-kind={view.kind} data-page-id={view.pageId}
    data-zoom={view.zoom} data-x={view.x} data-y={view.y} data-room-id={view.roomId}
    className={`relative min-h-48 flex-1 touch-none overflow-hidden bg-surface-sunk select-none focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-brand ${drawing ? 'cursor-crosshair' : 'cursor-grab active:cursor-grabbing'}`}
    onPointerDown={down} onPointerMove={move} onPointerUp={end} onPointerCancel={end} onLostPointerCapture={end}
    onPointerLeave={() => point(null)} tabIndex={0} role="region" aria-label="Review sheet. Use arrows to pan, plus and minus to zoom, or zero to fit."
    onKeyDown={event => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      const next = { ...view };
      switch (event.key) {
        case 'ArrowLeft': next.x = clamp(view.x - w * 0.1 / width); break;
        case 'ArrowRight': next.x = clamp(view.x + w * 0.1 / width); break;
        case 'ArrowUp': next.y = clamp(view.y - h * 0.1 / height); break;
        case 'ArrowDown': next.y = clamp(view.y + h * 0.1 / height); break;
        case '=': case '+': next.zoom = zoomLevel(view.zoom * 1.25); break;
        case '-': next.zoom = zoomLevel(view.zoom / 1.25); break;
        case '0': next.zoom = 1; next.x = next.y = 0.5; break;
        default: return;
      }
      event.preventDefault();
      point(null);
      navigate(next);
    }}>
    <div ref={sheet} data-testid="review-sheet" className="light pointer-events-none absolute bg-white shadow-md"
      style={{ width, height, left, top }}>
      <svg className="absolute inset-0 size-full" viewBox={`0 0 ${doc.width} ${doc.height}`} preserveAspectRatio="none">
        {doc.artwork}
        {!!room?.points.length && <polygon points={room.points.join(' ')} className="fill-brand/10 stroke-brand"
          vectorEffect="non-scaling-stroke" strokeWidth={2}/>}
      </svg>
      <PlanLabels doc={doc} scale={width / doc.width}/>
      <svg className="absolute inset-0 size-full" viewBox="0 0 1 1" preserveAspectRatio="none">
        {strokes.map(stroke => <Mark key={stroke.id} points={stroke.points} style={stroke.style} author={stroke}/>)}
        {preview.map((points, i) => <Mark key={i} points={points} style={me.style}/>)}
        {draft && <Mark points={draft} style={me.style}/>}
      </svg>
    </div>
    {peers.map(peer => {
      if (!peer.pointer || !samePage(peer.view, view)) return null;
      const x = left + peer.pointer.x * width, y = top + peer.pointer.y * height;
      if (x < 0 || x > w || y < 0 || y > h) return null;
      return <div key={peer.userId} data-testid="review-pointer" data-user-id={peer.userId}
        className={`light pointer-events-none absolute ${pen(peer.style).ink}`} style={{ left: x, top: y }}>
        <MousePointer2 className="size-5 fill-current stroke-white drop-shadow-sm"/>
        <span className={`absolute w-max max-w-44 rounded-choice bg-white px-2 py-1 text-small font-semibold shadow-sm ${x > w / 2 ? 'right-0' : 'left-4'} ${y > h / 2 ? 'bottom-full' : 'top-4'}`}>
          {peer.name}
        </span>
      </div>;
    })}
  </div>;
}
