import { useEffect, useRef, useState, type PointerEvent, type RefObject } from 'react';

type Point = { x: number; y: number };
type View = Point & { zoom: number; angle: number };
type Gesture = { start: Point; distance: number; angle: number; view: View; target: 'photo' | 'mark' };
const initial: View = { zoom: 1, angle: 0, x: 0, y: 0 };
const clamp = (n: number, limit: number) => Math.min(limit, Math.max(-limit, n));

function rotate(p: Point, angle: number) {
  const cos = Math.cos(angle), sin = Math.sin(angle);
  return { x: p.x * cos - p.y * sin, y: p.x * sin + p.y * cos };
}

/** Pinch and twist the view, or report a relative transform for the selected mark.
 * View changes are temporary, independent of the photo's saved crop and quarter turns. */
export function useMarkupView(
  area: RefObject<HTMLDivElement | null>, box: { w: number; h: number }, enabled: boolean,
  resizeSelection: ((factor: number) => void) | null,
) {
  const [view, setView] = useState(initial);
  const pointers = useRef(new Map<number, Point>());
  const nav = useRef<Gesture | null>(null);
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
  // Invert the stage transform. Its bounding rectangle includes empty corners after rotation.
  const at = (x: number, y: number) => {
    const p = center(x, y);
    const q = rotate({ x: p.x - view.x, y: p.y - view.y }, -view.angle);
    const fraction = (offset: number, size: number) => 0.5 + clamp(offset / (size * view.zoom), 0.5);
    return { x: fraction(q.x, box.w), y: fraction(q.y, box.h) };
  };
  const reposition = (from: View, start: Point, next: Point, scale: number, turn: number) => {
    const zoom = Math.max(1, Math.min(8, from.zoom * scale));
    const k = zoom / from.zoom;
    const angle = from.angle + turn;
    // Keep the same photo point under the fingers as the distance and direction change.
    const offset = rotate({ x: from.x - start.x, y: from.y - start.y }, turn);
    // Clamp along the photo axes, keeping its empty rotated corners out of the center.
    const local = rotate({ x: next.x + offset.x * k, y: next.y + offset.y * k }, -angle);
    const cos = Math.abs(Math.cos(angle)), sin = Math.abs(Math.sin(angle));
    const { clientWidth: w, clientHeight: h } = area.current!;
    const bound = (size: number, viewport: number) => Math.max(0, size * zoom / 2 - viewport * 0.35);
    const pan = rotate({
      x: clamp(local.x, bound(box.w, Math.hypot(w * cos, h * sin))),
      y: clamp(local.y, bound(box.h, Math.hypot(h * cos, w * sin))),
    }, angle);
    setView({ zoom, angle, ...pan });
  };
  const gesture = () => {
    const [a, b] = pointers.current.values();
    if (!b) return { start: a!, distance: 0, angle: 0 };
    const dx = b.x - a.x, dy = b.y - a.y;
    return {
      start: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 },
      distance: Math.max(1, Math.hypot(dx, dy)),
      angle: Math.atan2(dy, dx),
    };
  };
  const startPan = () => { nav.current = { ...gesture(), view, target: 'photo' }; };
  const down = (e: PointerEvent) => {
    if (pointers.current.size >= 2 || nav.current?.target === 'mark') return 'ignore';
    e.currentTarget.setPointerCapture(e.pointerId);
    pointers.current.set(e.pointerId, center(e.clientX, e.clientY));
    if (pointers.current.size < 2) return 'single';
    nav.current = { ...gesture(), view, target: resizeSelection ? 'mark' : 'photo' };
    return 'pinch';
  };
  const move = (e: PointerEvent) => {
    if (!pointers.current.has(e.pointerId)) return true;
    pointers.current.set(e.pointerId, center(e.clientX, e.clientY));
    const n = nav.current;
    if (!n) return false;
    const next = gesture();
    const factor = n.distance ? next.distance / n.distance : 1;
    const turn = next.angle - n.angle;
    if (n.target === 'mark') return { factor, degrees: turn * 180 / Math.PI };
    reposition(n.view, n.start, next.start, factor, turn);
    return true;
  };
  const up = (e: PointerEvent) => {
    if (!pointers.current.delete(e.pointerId)) return 'ignore';
    const target = nav.current?.target;
    if (!target) return 'single';
    nav.current = null;
    if (target === 'mark') {
      // Consume the remaining finger so it cannot pan, deselect, or add a second edit.
      pointers.current.clear();
      return 'mark';
    }
    if (pointers.current.size) startPan();
    return 'ignore';
  };
  useEffect(() => {
    if (!enabled) return;
    const node = area.current!;
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      if (pointers.current.size) return;
      const factor = Math.exp(-clamp(e.deltaY * 0.003, 1));
      if (resizeSelection) { resizeSelection(factor); return; }
      const p = center(e.clientX, e.clientY);
      reposition(view, p, p, factor, 0);
    };
    node.addEventListener('wheel', wheel, { passive: false });
    return () => node.removeEventListener('wheel', wheel);
  });
  return { view, at, reset, down, move, up, startPan };
}
