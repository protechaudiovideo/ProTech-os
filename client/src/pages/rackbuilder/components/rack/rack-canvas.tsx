import { useRef, type MutableRefObject, type PointerEvent as RPointerEvent } from 'react';
import { useDraggable, useDroppable } from '@dnd-kit/core';
import { Trash2 } from 'lucide-react';
import { getModel } from '@/pages/rackbuilder/lib/rack/library';
import { depthWarning, uLabel, validatePlacement } from '@/pages/rackbuilder/lib/rack/placement';
import type { DeviceModel, PlacedDevice, RackDoc } from '@/pages/rackbuilder/lib/rack/types';
import { RACK_TYPE_LABEL } from '@/pages/rackbuilder/lib/rack/types';
import { cn } from '@/lib/utils';
import { DeviceFace } from './device-face';

export interface LandingPreview {
  model: DeviceModel;
  uBottom: number;
  ok: boolean;
  reason?: string;
  warning?: string;
}

interface Props {
  doc: RackDoc;
  uPx: number;
  mountW: number;
  selection: string[];
  armed: DeviceModel | null;
  preview: LandingPreview | null;
  hoverU: number | null;
  draggingDeviceId: string | null;
  mountRef: MutableRefObject<HTMLDivElement | null>;
  onSelect: (id: string, additive: boolean) => void;
  onClearSelection: () => void;
  onSlotClick: (u: number) => void;
  onSlotHover: (u: number | null) => void;
  onZoomWheel: (delta: number) => void;
  compact?: boolean;
}

const RAIL_W = 20;
const NUM_W = 26;

export function RackCanvas(p: Props) {
  const { doc, uPx, mountW } = p;
  const H = doc.rack.heightU;
  const scrollRef = useRef<HTMLDivElement>(null);
  const pan = useRef<{ x: number; y: number; sl: number; st: number } | null>(null);
  const { setNodeRef: setRackDrop } = useDroppable({ id: 'rack' });
  const { setNodeRef: setTrashDrop, isOver: overTrash } = useDroppable({ id: 'trash' });

  const rows = Array.from({ length: H }, (_, i) => H - i);

  const onPanStart = (e: RPointerEvent<HTMLDivElement>) => {
    if (e.pointerType !== 'mouse' || e.button !== 0) return;
    const t = e.target as HTMLElement;
    if (t.closest('[data-rack-interactive]')) return;
    const el = scrollRef.current;
    if (!el) return;
    pan.current = { x: e.clientX, y: e.clientY, sl: el.scrollLeft, st: el.scrollTop };
    el.setPointerCapture(e.pointerId);
  };
  const onPanMove = (e: RPointerEvent<HTMLDivElement>) => {
    const el = scrollRef.current;
    if (!pan.current || !el) return;
    el.scrollLeft = pan.current.sl - (e.clientX - pan.current.x);
    el.scrollTop = pan.current.st - (e.clientY - pan.current.y);
  };
  const onPanEnd = (e: RPointerEvent<HTMLDivElement>) => {
    if (pan.current) {
      const moved = Math.abs(e.clientX - pan.current.x) + Math.abs(e.clientY - pan.current.y);
      if (moved < 4) p.onClearSelection();
    }
    pan.current = null;
  };

  const previewRange = p.preview ? { lo: p.preview.uBottom, hi: p.preview.uBottom + p.preview.model.ru - 1 } : null;
  const armedRange =
    p.armed && p.hoverU != null ? { lo: p.hoverU, hi: p.hoverU + p.armed.ru - 1 } : null;
  const highlight = previewRange ?? armedRange;

  return (
    <div className="relative flex-1 min-w-0 min-h-0">
      <div
        ref={scrollRef}
        className="absolute inset-0 overflow-auto canvas-grid cursor-grab active:cursor-grabbing"
        onPointerDown={onPanStart}
        onPointerMove={onPanMove}
        onPointerUp={onPanEnd}
        onPointerCancel={() => (pan.current = null)}
        onWheel={(e) => {
          if (e.ctrlKey || e.metaKey) {
            e.preventDefault();
            p.onZoomWheel(e.deltaY < 0 ? 0.1 : -0.1);
          }
        }}
        data-testid="canvas-scroll"
      >
        <div className={cn("min-w-max min-h-full flex justify-center", p.compact ? "px-3 pt-4 pb-40" : "px-16 py-12")}>
          <div className="flex flex-col items-center">
            <div className="mb-3 flex flex-wrap items-baseline gap-x-3 font-mono text-[11px] text-muted-foreground" style={{ width: mountW + 2 * (RAIL_W + NUM_W) + 24 }}>
              <span className="uppercase tracking-[0.14em]">Front elevation</span>
              <span className="ml-auto tnum">{H}U · {RACK_TYPE_LABEL[doc.rack.type]} · {doc.rack.depthIn}" usable</span>
            </div>
            {/* Frame */}
            <div
              className="relative rounded-[6px] p-3 shadow-[0_18px_40px_-12px_hsl(220_40%_10%/.45)]"
              style={{ background: 'linear-gradient(180deg, hsl(var(--rack-frame-hi)), hsl(var(--rack-frame)))' }}
            >
              {doc.rack.type === 'swing' && (
                <div className="absolute -left-[7px] top-6 bottom-6 flex flex-col justify-between">
                  {[0, 1, 2].map((i) => (
                    <span key={i} className="h-10 w-[7px] rounded-l-sm bg-[hsl(var(--rack-frame-hi))] border border-black/30" />
                  ))}
                </div>
              )}
              <div className="h-2 mb-1 rounded-sm bg-black/25" />
              <div className="flex">
                <UNumbers rows={rows} uPx={uPx} side="left" highlight={highlight} />
                <Rail rows={rows} uPx={uPx} />
                <div
                  ref={(el) => {
                    setRackDrop(el);
                    p.mountRef.current = el;
                  }}
                  className="relative"
                  style={{ width: mountW, height: H * uPx, background: 'hsl(var(--mount))' }}
                  data-testid="rack-mount"
                >
                  {/* U row guides / tap targets */}
                  {rows.map((u, i) => (
                    <div
                      key={u}
                      data-rack-interactive={p.armed ? '' : undefined}
                      onClick={p.armed ? () => p.onSlotClick(u) : undefined}
                      onPointerEnter={p.armed ? () => p.onSlotHover(u) : undefined}
                      className={cn('absolute left-0 right-0 border-t border-white/[0.04]', p.armed && 'cursor-copy hover:bg-white/[0.03]')}
                      style={{ top: i * uPx, height: uPx }}
                      data-testid={`slot-u${u}`}
                    />
                  ))}
                  {doc.devices.map((d) => (
                    <RackDevice
                      key={d.id}
                      doc={doc}
                      device={d}
                      uPx={uPx}
                      selected={p.selection.includes(d.id)}
                      dragging={p.draggingDeviceId === d.id}
                      passthrough={!!p.armed}
                      onSelect={p.onSelect}
                    />
                  ))}
                  {p.preview && <Ghost H={H} uPx={uPx} {...p.preview} />}
                  {!p.preview && p.armed && p.hoverU != null && <ArmedGhost doc={doc} model={p.armed} uBottom={p.hoverU} uPx={uPx} />}
                  {doc.devices.length === 0 && !p.preview && (
                    <div className="absolute inset-0 flex items-center justify-center pointer-events-none p-6">
                      <div className="text-center max-w-[260px]">
                        <p className="text-[13px] font-medium text-[hsl(215_16%_78%)]">Empty rack</p>
                        <p className="mt-1 text-[11.5px] leading-relaxed text-[hsl(215_12%_58%)]">
                          {p.compact ? 'Open the library, tap an item, then tap a U position.' : 'Drag equipment from the library, or tap an item then tap a U position.'}
                        </p>
                      </div>
                    </div>
                  )}
                </div>
                <Rail rows={rows} uPx={uPx} />
                <UNumbers rows={rows} uPx={uPx} side="right" highlight={highlight} />
              </div>
              <div className="h-2 mt-1 rounded-sm bg-black/25" />
            </div>
            {doc.rack.type === 'floor' && (
              <div className="flex justify-between" style={{ width: mountW + 2 * (RAIL_W + NUM_W) }}>
                {[0, 1].map((i) => <span key={i} className="h-2 w-8 rounded-b bg-[hsl(var(--rack-frame))]" />)}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Drag-out removal target */}
      <div
        ref={setTrashDrop}
        className={cn(
          'absolute left-1/2 bottom-5 -translate-x-1/2 flex items-center gap-2 rounded-md border px-4 py-2.5 text-[12px] font-medium transition-all duration-150',
          p.draggingDeviceId ? 'opacity-100 translate-y-0' : 'opacity-0 translate-y-3 pointer-events-none',
          overTrash
            ? 'bg-destructive text-destructive-foreground border-destructive scale-105'
            : 'bg-card/95 text-destructive border-destructive/40 backdrop-blur',
        )}
        data-testid="drop-remove"
      >
        <Trash2 className="h-4 w-4" />
        {overTrash ? 'Release to remove from rack' : 'Drag here to remove'}
      </div>
    </div>
  );
}

function RackDevice({
  doc, device, uPx, selected, dragging, passthrough, onSelect,
}: {
  doc: RackDoc; device: PlacedDevice; uPx: number; selected: boolean; dragging: boolean; passthrough: boolean;
  onSelect: (id: string, additive: boolean) => void;
}) {
  const model = getModel(device.modelId);
  const { setNodeRef, listeners, attributes } = useDraggable({ id: `dev:${device.id}`, data: { kind: 'device', deviceId: device.id } });
  if (!model) return null;
  const H = doc.rack.heightU;
  const hi = device.uBottom + model.ru - 1;
  return (
    <div
      ref={setNodeRef}
      {...listeners}
      {...attributes}
      data-rack-interactive=""
      role="button"
      aria-pressed={selected}
      aria-label={`${device.name}, ${uLabel(device.uBottom, hi)}`}
      onClick={(e) => {
        e.stopPropagation();
        onSelect(device.id, e.shiftKey || e.metaKey || e.ctrlKey);
      }}
      className={cn('absolute left-0 right-0 px-[1px] py-[1px] outline-none cursor-grab touch-manipulation', dragging && 'opacity-30', passthrough && 'pointer-events-none')}
      style={{ top: (H - hi) * uPx, height: model.ru * uPx, zIndex: selected ? 3 : 2 }}
      data-testid={`device-${device.id}`}
    >
      <DeviceFace model={model} name={device.name} heightPx={model.ru * uPx - 2} uText={uLabel(device.uBottom, hi)} selected={selected} warning={depthWarning(doc, device)} />
    </div>
  );
}

function Ghost({ H, uPx, model, uBottom, ok, reason, warning }: LandingPreview & { H: number; uPx: number }) {
  const hi = uBottom + model.ru - 1;
  const top = (H - hi) * uPx;
  const tone = !ok ? 'var(--destructive)' : warning ? 'var(--warn)' : 'var(--ok)';
  return (
    <div
      className="absolute left-0 right-0 pointer-events-none z-10 rounded-[2px]"
      style={{ top, height: model.ru * uPx, background: `hsl(${tone} / .16)`, outline: `1.5px dashed hsl(${tone})`, outlineOffset: -1 }}
      data-testid="landing-preview"
    >
      <span
        className="absolute -right-2 translate-x-full top-0 whitespace-nowrap rounded-sm px-1.5 py-0.5 text-[10.5px] font-medium font-mono"
        style={{ background: `hsl(${tone})`, color: 'hsl(0 0% 100%)' }}
      >
        {ok ? `${uLabel(Math.max(uBottom, 1), hi)}${warning ? ' · tight' : ''}` : reason}
      </span>
    </div>
  );
}

function ArmedGhost({ doc, model, uBottom, uPx }: { doc: RackDoc; model: DeviceModel; uBottom: number; uPx: number }) {
  const v = validatePlacement(doc, model, uBottom);
  return <Ghost H={doc.rack.heightU} uPx={uPx} model={model} uBottom={uBottom} ok={v.ok} reason={v.reason} warning={v.warning} />;
}

function Rail({ rows, uPx }: { rows: number[]; uPx: number }) {
  return (
    <div
      className="relative shrink-0 border-x border-black/40"
      style={{ width: RAIL_W, background: 'linear-gradient(90deg, hsl(var(--rail-hi)), hsl(var(--rail)) 45%, hsl(var(--rail)) 70%, hsl(var(--rail-hi)))' }}
    >
      {rows.map((u, i) => (
        <div key={u} className="relative flex flex-col items-center justify-around border-t border-black/15" style={{ height: uPx, marginTop: i === 0 ? 0 : undefined }}>
          {[0, 1, 2].map((k) => (
            <span key={k} className="block rounded-[1px] shadow-[inset_0_1px_1px_#000c,0_1px_0_#fff5]" style={{ width: 7, height: Math.max(4, Math.min(7, uPx / 5)), background: 'hsl(var(--hole))' }} />
          ))}
        </div>
      ))}
    </div>
  );
}

function UNumbers({ rows, uPx, side, highlight }: { rows: number[]; uPx: number; side: 'left' | 'right'; highlight: { lo: number; hi: number } | null }) {
  return (
    <div className="shrink-0" style={{ width: NUM_W }}>
      {rows.map((u) => {
        const on = highlight && u >= highlight.lo && u <= highlight.hi;
        return (
          <div
            key={u}
            className={cn('flex items-center font-mono text-[10.5px] tnum transition-colors', side === 'left' ? 'justify-end pr-1.5' : 'justify-start pl-1.5', on ? 'text-[hsl(var(--primary))] font-semibold' : 'text-[hsl(var(--ulabel))]')}
            style={{ height: uPx }}
          >
            {u}
          </div>
        );
      })}
    </div>
  );
}
