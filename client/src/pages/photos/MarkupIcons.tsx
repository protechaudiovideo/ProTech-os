import { useRef, useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { Search, X } from 'lucide-react';
import { CATEGORIES, DEVICES, DEVICE_MAP, shapeSize } from '@shared/layout/devices';
import { iconPrims } from '@shared/layout/geometry';
import type { MarkupShape } from '@shared/photos';
import { SearchSurface } from '@/components/ui/design-surface';
import { IconButton } from '@/components/ds/icon-button';
import { Input } from '@/components/ui/input';
import { IconPreview } from '../layout/Prims';

type IconShape = Extract<MarkupShape, { t: 'icon' }>;

export function MarkupIconPicker({ onPick, onClose }: { onPick: (key: string) => void; onClose: () => void }) {
  const [query, setQuery] = useState('');
  const search = useRef<HTMLInputElement>(null);
  const terms = query.toLowerCase().trim().split(/\s+/);
  const matches = DEVICES.filter(d => {
    const keywords = [d.name, d.code, d.category, d.type].join(' ').toLowerCase();
    return terms.every(term => keywords.includes(term));
  });
  return (
    <Dialog.Root open onOpenChange={open => { if (!open) onClose(); }}>
      <Dialog.Overlay className="fixed inset-0 z-[120] bg-black/60" />
      <Dialog.Content aria-describedby={undefined} data-testid="markup-icon-picker"
        className="fixed left-1/2 z-[121] flex w-[calc(100%-1.5rem)] max-w-lg -translate-x-1/2 -translate-y-1/2 flex-col rounded-2xl border border-white/15 bg-[#1c1c1e] text-white shadow-2xl"
        style={{ top: 'var(--dialog-center)', height: 'min(620px, var(--dialog-space) - 32px)' }}>
        <div className="shrink-0 border-b border-white/10 px-4 pb-3 pt-2">
          <div className="mb-2 flex items-center justify-between">
            <Dialog.Title className="text-lg font-semibold">Floor plan icons</Dialog.Title>
            <Dialog.Close asChild>
              <IconButton icon={X} tabIndex={0} aria-label="Close icons" className="dark -mr-2 size-10 rounded-full text-white" />
            </Dialog.Close>
          </div>
          <SearchSurface variant="inline" className="dark flex h-10 items-center gap-2 px-3">
            <Search className="size-4 shrink-0 text-white/60" />
            <Input ref={search} type="search" aria-label="Search icons" placeholder="Search name, code or category"
              className="flex-1 px-0 text-white"
              data-testid="input-markup-icon-search" value={query} onChange={e => setQuery(e.target.value)} />
            {query && <IconButton icon={X} tabIndex={0} aria-label="Clear search" className="-mr-2 size-10 rounded-full text-white/70"
              onClick={() => { setQuery(''); search.current?.focus(); }} />}
          </SearchSurface>
        </div>
        <div className="min-h-0 space-y-4 overflow-y-auto overscroll-contain p-4">
          {!matches.length && <p role="status" className="py-5 text-center text-sm text-white/70">No matching icons</p>}
          {CATEGORIES.map(category => {
            const items = matches.filter(d => d.category === category);
            if (!items.length) return null;
            return (
              <section key={category}>
                <h3 className="mb-2 text-sm font-semibold text-white/75">{category}</h3>
                <div className="grid grid-cols-2 gap-2 min-[360px]:grid-cols-3 sm:grid-cols-4">
                  {items.map(d => (
                    <button type="button" tabIndex={0} key={d.type} onClick={() => onPick(d.type)} data-testid={`markup-icon-${d.type}`}
                      className="flex flex-col items-center gap-1.5 rounded-xl bg-white/[0.07] px-1 py-2 text-center text-xs font-medium leading-4 hover:bg-white/15 active:bg-white/20">
                      <IconPreview def={d} size={36} />
                      <span className="max-w-full wrap-break-word">{d.name}</span>
                    </button>
                  ))}
                </div>
              </section>
            );
          })}
        </div>
      </Dialog.Content>
    </Dialog.Root>
  );
}

// The stamp and its label share one footprint for selection, positioning and JPEG export.
function iconLayout(ctx: CanvasRenderingContext2D, s: IconShape, w: number, h: number) {
  const def = DEVICE_MAP[s.key]!;
  const [iw, ih] = shapeSize(def.shape, def.code);
  const long = Math.max(w, h);
  const unit = long * s.w / Math.max(iw, ih);
  const size = Math.min(w * 0.075, long * Math.min(0.036, Math.max(0.02, s.w * 0.25))) * (s.labelScale ?? 1);
  const font = `600 ${size}px system-ui, sans-serif`;
  ctx.save();
  ctx.font = font;
  const labelW = ctx.measureText(def.name).width + size;
  ctx.restore();
  const labelH = 1.55 * size;
  const labelY = s.y * h + ih * unit / 2 + size * 0.25;
  const width = Math.max(iw * unit, labelW);
  const y = s.y * h - ih * unit / 2;
  const bounds = { x: s.x * w - width / 2, y, width, height: labelY + labelH - y };
  return { bounds, def, unit, font, labelW, labelH, labelY };
}

export function iconBounds(ctx: CanvasRenderingContext2D, s: IconShape, w: number, h: number) {
  return iconLayout(ctx, s, w, h).bounds;
}

/** The same vector marks used by Floor Plan Design. Render synchronously even on the first save. */
export function drawMarkupIcon(ctx: CanvasRenderingContext2D, s: IconShape, w: number, h: number) {
  const { def, unit, font, labelW, labelH, labelY } = iconLayout(ctx, s, w, h);
  ctx.save();
  ctx.translate(s.x * w, s.y * h);
  ctx.scale(unit, unit);
  ctx.lineJoin = 'round';
  for (const p of iconPrims(def)) {
    if (p.k === 'text') continue; // Only legends use text. Device codes are vector paths.
    ctx.save();
    const path = new Path2D(p.k === 'path' ? p.d : '');
    switch (p.k) {
      case 'path':
        ctx.translate(p.x, p.y);
        ctx.scale(p.scale, p.scale);
        break;
      case 'rect':
        path.rect(p.x, p.y, p.w, p.h);
        break;
      case 'circle':
        path.arc(p.cx, p.cy, p.r, 0, Math.PI * 2);
        break;
      case 'poly':
        for (const [x, y] of p.pts) path.lineTo(x, y);
        if (!p.open) path.closePath();
        break;
    }
    if (p.fill) { ctx.fillStyle = p.fill; ctx.fill(path); }
    if (p.stroke && p.sw) { ctx.strokeStyle = p.stroke; ctx.lineWidth = p.sw; ctx.stroke(path); }
    ctx.restore();
  }
  ctx.restore();

  ctx.save();
  ctx.fillStyle = 'rgba(0, 0, 0, 0.8)';
  ctx.beginPath();
  ctx.roundRect(s.x * w - labelW / 2, labelY, labelW, labelH, labelH / 4);
  ctx.fill();
  ctx.fillStyle = '#fff';
  ctx.font = font;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(def.name, s.x * w, labelY + labelH / 2);
  ctx.restore();
}
