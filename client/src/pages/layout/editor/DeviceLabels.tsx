import { useLayoutEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { DEVICE_MAP } from '@shared/layout/devices';
import { deviceBounds, deviceDimensions, deviceUnit } from '@shared/layout/geometry';
import type { Device, PlanDoc } from '@shared/layout/types';

type Size = { w: number; h: number };
type Box = Size & { x: number; y: number };
type Marker = { id: string; x: number; y: number; rx: number; ry: number };
type Placement = Box & { x1: number; y1: number; x2: number; y2: number };

const clamp = (x: number, lo: number, hi: number) => Math.max(lo, Math.min(x, hi));
const gap = 5;
const offsets = [0, -0.25, 0.25, -0.45, 0.45, -0.65, 0.65];

function blocked(x: number, y: number, w: number, h: number, occupied: Box[], margin = gap) {
  return occupied.some(b => x < b.x + b.w + margin && x + w + margin > b.x &&
    y < b.y + b.h + margin && y + h + margin > b.y);
}

// Work in screen pixels. Keep callouts near their own icon, then try the other
// sides and short leaders before deferring a crowded name until the next zoom.
function place(m: Marker, { w, h }: Size, bounds: Size, occupied: Box[]): Placement | undefined {
  if (w + 2 * gap > bounds.w || h + 2 * gap > bounds.h) return;
  for (const distance of [8, 28, 52, 76]) {
    for (const offset of offsets) {
      const cx = m.x - w / 2, cy = m.y - h / 2;
      for (const [left, top] of [
        [cx + offset * w, m.y + m.ry + distance],
        [cx + offset * w, m.y - m.ry - distance - h],
        [m.x + m.rx + distance, cy + offset * h],
        [m.x - m.rx - distance - w, cy + offset * h],
      ]) {
        const x = clamp(Math.round(left), gap, bounds.w - w - gap);
        const y = clamp(Math.round(top), gap, bounds.h - h - gap);
        if (blocked(x, y, w, h, occupied)) continue;
        // Attach to the nearest edge, clear of the rounded corners.
        const x2 = clamp(m.x, x + 7, x + w - 7), y2 = clamp(m.y, y + 7, y + h - 7);
        const dx = x2 - m.x, dy = y2 - m.y;
        const t = Math.min(m.rx / Math.abs(dx), m.ry / Math.abs(dy));
        const x1 = m.x + dx * t, y1 = m.y + dy * t;
        // Reserve the short leader as well. A line running under a neighbour
        // makes the name look like it belongs to the wrong device.
        const length = Math.hypot(x2 - x1, y2 - y1);
        let clear = true;
        for (let step = 4; step < length; step += 4) {
          const f = step / length;
          if (blocked(x1 + (x2 - x1) * f, y1 + (y2 - y1) * f, 0, 0, occupied, 1)) {
            clear = false;
            break;
          }
        }
        if (clear) return { x, y, w, h, x1, y1, x2, y2 };
      }
    }
  }
}

type Props = {
  devices: Device[]; doc: Pick<PlanDoc, 'iconScale'>; pageWidth: number;
  view: { tx: number; ty: number; s: number }; legend?: Box;
  selected: Set<string>; actions?: Box; onDetails?: (id: string) => void; editable: boolean; coarse: boolean;
};

export function DeviceLabels({ devices, doc, pageWidth, view, legend, selected, actions, onDetails, editable, coarse }: Props) {
  const root = useRef<HTMLDivElement>(null);
  const [sizes, setSizes] = useState(new Map<string, Size>());
  // Measure the actual system font and wrapping only when content or bounds
  // change. Panning and pinching require no DOM reads.
  const names = JSON.stringify(devices.map(d => [d.id, d.label]));
  useLayoutEffect(() => {
    const el = root.current!;
    const observer = new ResizeObserver(entries => {
      setSizes(old => {
        const next = new Map(old);
        for (const entry of entries) {
          const target = entry.target as HTMLElement;
          next.set(target.dataset.marker ?? '', { w: target.offsetWidth, h: target.offsetHeight });
        }
        return next;
      });
    });
    observer.observe(el);
    el.querySelectorAll('[data-marker]').forEach(node => observer.observe(node, { box: 'border-box' }));
    return () => observer.disconnect();
  }, [names]);

  const { tx, ty, s } = view;
  const bounds = sizes.get('');
  const occupied: Box[] = [];
  const positions = new Map<string, Placement>();
  const visible: Marker[] = [];
  if (actions) occupied.push(actions);
  if (legend) occupied.push({ x: tx + legend.x * s, y: ty + legend.y * s, w: legend.w * s, h: legend.h * s });
  if (bounds) {
    for (const d of devices) {
      const def = DEVICE_MAP[d.type];
      if (!def) continue;
      const { halfWidth, halfHeight } = deviceBounds(doc, pageWidth, d);
      const angle = d.rot * Math.PI / 180;
      const cos = Math.cos(angle), sin = Math.sin(angle);
      const x = tx + d.x * s, y = ty + d.y * s;
      const handles = selected.has(d.id) && editable;
      const pad = handles ? (coarse ? 20 : 12) : selected.has(d.id) || d.flagged ? 4 : 0;
      const rx = halfWidth * s + pad;
      const ry = halfHeight * s + pad;
      if (x + rx < 0 || x - rx > bounds.w || y + ry < 0 || y - ry > bounds.h) continue;
      occupied.push({ x: x - rx, y: y - ry, w: 2 * rx, h: 2 * ry });
      if (handles) {
        const [, h] = deviceDimensions(d, deviceUnit(doc, pageWidth, d));
        const reach = h * s / 2 + (coarse ? 40 : 30);
        occupied.push({ x: x + sin * reach - 14, y: y - cos * reach - 14, w: 28, h: 28 });
      }
      if (d.label?.trim() && sizes.has(d.id)) visible.push({ id: d.id, x, y, rx, ry });
    }
    visible.sort((a, b) => Number(selected.has(b.id)) - Number(selected.has(a.id)));
    for (const m of visible) {
      const box = place(m, sizes.get(m.id)!, bounds, occupied);
      if (!box) continue;
      occupied.push(box, {
        x: Math.min(box.x1, box.x2), y: Math.min(box.y1, box.y2),
        w: Math.abs(box.x2 - box.x1), h: Math.abs(box.y2 - box.y1),
      });
      positions.set(m.id, box);
    }
  }

  const hint = bounds && visible.length > positions.size &&
    [12, bounds.h - 40].find(y => !blocked(bounds.w / 2 - 92, y, 184, 28, occupied));

  return (
    <div ref={root} className="pointer-events-none absolute inset-0 select-none">
      <svg className="absolute inset-0 size-full" aria-hidden="true">
        {Array.from(positions, ([id, { x1, y1, x2, y2 }]) => (
          <line key={id} x1={x1} y1={y1} x2={x2} y2={y2} stroke="#64748b" strokeWidth={1.25} />
        ))}
      </svg>
      {typeof hint === 'number' && (
        <span className="absolute left-1/2 -translate-x-1/2 whitespace-nowrap rounded-full bg-ink/90 px-3 py-1 text-label text-surface" style={{ top: hint }}>
          Zoom in for more labels
        </span>
      )}
      {devices.map(d => {
        if (!d.label?.trim()) return null;
        const box = positions.get(d.id);
        return (
          <span key={d.id} data-marker={d.id} data-plan-label={box ? d.id : undefined}
            className="absolute left-0 top-0 w-max max-w-32 md:max-w-44 rounded-sm border border-slate-300 bg-white px-1 py-0.5 text-center text-small font-mono font-medium tracking-tight leading-4 text-balance text-slate-900 shadow-xs wrap-anywhere"
            style={box ? { transform: `translate(${box.x}px, ${box.y}px)` } : { visibility: 'hidden' }}>
            {d.label}
            {onDetails && box && <Button type="button" surface="document" className="pointer-events-auto absolute inset-0"
              aria-label={`Show details for ${d.label}`} onClick={() => onDetails(d.id)} />}
          </span>
        );
      })}
    </div>
  );
}
