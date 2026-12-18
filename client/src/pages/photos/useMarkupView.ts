import { useEffect, useRef, useState, type PointerEvent, type RefObject } from 'react';

type Point = { x: number; y: number };
type View = Point & { zoom: number };
const initial: View = { zoom: 1, x: 0, y: 0 };
const clamp = (n: number, limit: number) => Math.min(limit, Math.max(-limit, n));

/** Only the stage is transformed. All edits still use fractions of the canvas's live bounding rect. */
export function useMarkupView(area: RefObject<HTMLDivElement | null>, box: { w: number; h: number }, enabled: boolean) {
  const [view, setView] = useState(initial);
  const pointers = useRef(new Map<number, Point>());
  const nav = useRef<{ start: Point; distance: number; view: View } | null>(null);
  const reset = () => {
    pointers.current.clear();
    nav.current = null;
    setView(initial);
  };
  useEffect(reset, [box.w, box.h]);

  const center = (x: number, y: number) => {
    const r = area.current!.getBoundingClientRect();
    return { x: x - r.left - r.width / 2, y: y - r.top - r.height / 2 };
  };
  const reposition = (from: View, start: Point, next: Point, scale: number) => {
    const zoom = Math.max(1, Math.min(8, from.zoom * scale));
    const k = zoom / from.zoom;
    // Allow a little room to move an edge away from the toolbar, even at fit.
    const bound = (size: number, viewport: number) => Math.max(0, size * zoom / 2 - viewport * 0.35);
    setView({
      zoom,
      x: clamp(next.x + (from.x - start.x) * k, bound(box.w, area.current!.clientWidth)),
      y: clamp(next.y + (from.y - start.y) * k, bound(box.h, area.current!.clientHeight)),
    });
  };
  const gesture = () => {
    const [a, b] = pointers.current.values();
    if (!b) return { point: a!, distance: 0 };
    return {
      point: { x: (a!.x + b.x) / 2, y: (a!.y + b.y) / 2 },
      distance: Math.max(1, Math.hypot(a!.x - b.x, a!.y - b.y)),
    };
  };
  const startPan = () => {
    const { point, distance } = gesture();
    nav.current = { start: point, distance, view };
  };
  const down = (e: PointerEvent) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    pointers.current.set(e.pointerId, center(e.clientX, e.clientY));
    if (pointers.current.size < 2) return false;
    startPan();
    return true;
  };
  const move = (e: PointerEvent) => {
    if (!pointers.current.has(e.pointerId)) return true;
    pointers.current.set(e.pointerId, center(e.clientX, e.clientY));
    const n = nav.current;
    if (!n) return false;
    const { point, distance } = gesture();
    reposition(n.view, n.start, point, n.distance ? distance / n.distance : 1);
    return true;
  };
  const up = (e: PointerEvent) => {
    if (!pointers.current.delete(e.pointerId)) return true;
    if (!nav.current) return false;
    if (pointers.current.size) startPan();
    else nav.current = null;
    return true;
  };
  useEffect(() => {
    if (!enabled) return;
    const node = area.current!;
    const wheel = (e: WheelEvent) => {
      if (pointers.current.size) return;
      e.preventDefault();
      const p = center(e.clientX, e.clientY);
      reposition(view, p, p, Math.exp(-e.deltaY * 0.003));
    };
    node.addEventListener('wheel', wheel, { passive: false });
    return () => node.removeEventListener('wheel', wheel);
  });
  return { view, reset, down, move, up, startPan };
}
